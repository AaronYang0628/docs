// Separate L7 ingress for the fleet build. No DNS client or provider API.
package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	freshness = 35 * time.Second
	queueTime = 200 * time.Millisecond
	queueSize = 32
)

// The state feed is numeric only. Changing a destination or membership
// requires installing a matching new inventory on the receiving front.
type sample struct {
	At         int64 `json:"at"`
	Weight     int   `json:"weight"`
	Limit      int   `json:"limit"`
	Active     int   `json:"active"`
	TxKbps     int   `json:"txKbps"`
	BudgetKbps int   `json:"budgetKbps"`
}

type snapshot struct {
	Fleet string            `json:"fleet"`
	At    int64             `json:"at"`
	Nodes map[string]sample `json:"nodes"`
}

type node struct {
	id string
	sample
	readyUntil time.Time
	inflight   int
	external   int
	credit     float64
	requests   uint64
	backend503 uint64
	failures   uint64
}

type pool struct {
	mu       sync.Mutex
	fleet    string
	nodes    []*node
	at       int64
	wake     chan struct{}
	waiting  int
	queued   uint64
	rejected uint64
}

func (p *pool) notify() {
	if p.wake != nil {
		close(p.wake)
		p.wake = nil
	}
}

func fresh(at int64, now time.Time) bool {
	age := now.Sub(time.UnixMilli(at))
	return at > 0 && age >= -2*time.Second && age <= freshness
}

func (p *pool) update(s snapshot, now time.Time) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s.Fleet != p.fleet || !fresh(s.At, now) || s.At < p.at || len(s.Nodes) != len(p.nodes) {
		return errors.New("stale or mismatched pool")
	}
	for _, n := range p.nodes {
		v, ok := s.Nodes[n.id]
		if !ok || v.Weight < 0 || v.Weight > 100 || v.At < 0 || v.At > s.At ||
			v.BudgetKbps < 1 || v.BudgetKbps > 10000000 || v.TxKbps < 0 ||
			v.Active < 0 || v.Active > 24 || v.Limit < 0 || v.Limit > 24 ||
			(v.At != 0 && (v.Limit < 8 || (n.At > 0 && v.At < n.At))) ||
			(s.At == p.at && v != n.sample) {
			return errors.New("invalid node state")
		}
	}
	if s.At == p.at {
		return nil
	}
	for _, n := range p.nodes {
		v := s.Nodes[n.id]
		if v.At != n.At {
			// The edge gauge already includes local streams. Estimate only
			// other fronts' work, then reserve each new request immediately.
			n.external = max(0, v.Active-n.inflight)
		}
		if n.Weight != v.Weight || v.At == 0 {
			n.credit = 0
		}
		if v.Weight == 0 || v.At == 0 {
			n.readyUntil = time.Time{}
		}
		n.sample = v
	}
	p.at = s.At
	p.notify()
	return nil
}

func (p *pool) health(n *node, ok bool, now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	n.readyUntil = time.Time{}
	if ok && n.Weight > 0 && fresh(n.At, now) {
		n.readyUntil = now.Add(25 * time.Second)
	} else {
		n.credit = 0
	}
	p.notify()
}

// Called with the pool locked. Smooth weighted round robin at equal load;
// shrink a busy member's share using both outstanding work and measured
// egress. A hot backend is a last resort, never a reason to exceed its cap.
func (p *pool) pick(now time.Time) *node {
	if !fresh(p.at, now) {
		return nil
	}
	var scores [10]float64
	var hot [10]bool
	cool := false
	for i, n := range p.nodes {
		used := n.inflight + n.external
		if n.Weight == 0 || !fresh(n.At, now) || !now.Before(n.readyUntil) || used >= n.Limit {
			n.credit = 0
			continue
		}
		pressure := max(float64(used)/float64(n.Limit), float64(n.TxKbps)/float64(n.BudgetKbps))
		hot[i] = pressure >= 0.85
		cool = cool || !hot[i]
		scores[i] = float64(n.Weight) * max(0.05, 1-pressure)
	}
	var chosen *node
	total := 0.0
	for i, n := range p.nodes {
		if scores[i] == 0 || (cool && hot[i]) {
			n.credit = 0
			continue
		}
		total += scores[i]
		n.credit += scores[i]
		if chosen == nil || n.credit > chosen.credit {
			chosen = n
		}
	}
	if chosen != nil {
		chosen.credit -= total
		chosen.inflight++
		chosen.requests++
	}
	return chosen
}

// Wait only before the first upstream attempt. No request body is buffered,
// replayed or reassigned, including when the selected backend returns 503.
func (p *pool) acquire(ctx context.Context) *node {
	p.mu.Lock()
	defer p.mu.Unlock()
	if ctx.Err() != nil {
		return nil
	}
	if n := p.pick(time.Now()); n != nil {
		return n
	}
	if p.waiting >= queueSize {
		p.rejected++
		return nil
	}
	p.waiting++
	p.queued++
	defer func() { p.waiting-- }()
	timer := time.NewTimer(queueTime)
	defer timer.Stop()
	for {
		if p.wake == nil {
			p.wake = make(chan struct{})
		}
		wake := p.wake
		p.mu.Unlock()
		select {
		case <-ctx.Done():
			p.mu.Lock()
			return nil
		case <-timer.C:
			p.mu.Lock()
			if ctx.Err() == nil {
				p.rejected++
			}
			return nil
		case <-wake:
			p.mu.Lock()
			if ctx.Err() != nil {
				return nil
			}
			if n := p.pick(time.Now()); n != nil {
				return n
			}
		}
	}
}

func (p *pool) release(n *node) {
	p.mu.Lock()
	defer p.mu.Unlock()
	n.inflight--
	p.notify()
}
