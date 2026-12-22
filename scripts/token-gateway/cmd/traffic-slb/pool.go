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
	maxSkew   = 0.10 // percentage-point gap on the 0–1 pressure scale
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
	// A reachable, saturated gate may reject its own health check. It
	// cannot receive more work, but must not trigger a direct bypass.
	fullUntil  time.Time
	busyUntil  time.Time
	inflight   int
	external   int
	credit     float64
	requests   uint64
	backend503 uint64
	diverted   uint64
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
			n.fullUntil = time.Time{}
		}
		n.sample = v
	}
	p.at = s.At
	p.notify()
	return nil
}

func (p *pool) health(n *node, ok bool, now time.Time) {
	p.recordProbe(n, ok, false, now)
}

func (p *pool) recordProbe(n *node, ok, busy bool, now time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	known := now.Before(n.readyUntil) || now.Before(n.fullUntil)
	n.readyUntil = time.Time{}
	n.fullUntil = time.Time{}
	if ok && n.Weight > 0 && fresh(n.At, now) {
		n.readyUntil = now.Add(25 * time.Second)
	} else {
		n.credit = 0
		if busy && known && n.Weight > 0 && fresh(n.At, now) && n.Limit > 0 &&
			(n.Active >= n.Limit || n.external+n.inflight >= n.Limit) {
			n.fullUntil = now.Add(25 * time.Second)
		}
	}
	p.notify()
}

// Called with the pool locked. Balance pressure first. Weights only choose
// between workers with comparable headroom, never force traffic onto a hot one.
func (p *pool) pick(now time.Time) *node {
	if !fresh(p.at, now) {
		return nil
	}
	var pressure [10]float64
	lowest := 1.0
	for i, n := range p.nodes {
		used := n.inflight + n.external
		if n.Weight == 0 || !fresh(n.At, now) || !now.Before(n.readyUntil) || now.Before(n.busyUntil) || used >= n.Limit {
			pressure[i] = 2 // unavailable, outside the normalized range
			continue
		}
		pressure[i] = min(1.0, max(float64(used)/float64(n.Limit), float64(n.TxKbps)/float64(n.BudgetKbps)))
		lowest = min(lowest, pressure[i])
	}
	var chosen *node
	total := 0.0
	for i, n := range p.nodes {
		if pressure[i] > lowest+maxSkew || (lowest < 0.85 && pressure[i] >= 0.85) {
			n.credit = 0
			continue
		}
		score := float64(n.Weight) * max(0.05, 1-pressure[i])
		total += score
		n.credit += score
		if chosen == nil || n.credit > chosen.credit {
			chosen = n
		}
	}
	if chosen != nil {
		chosen.credit -= total
		chosen.inflight++
	}
	return chosen
}

// Wait only before the first attempt. Never queue a second time.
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

// A second front may have filled the last slot since the load sample.
// Avoid sending the rest of this burst to the same full worker.
func (p *pool) divert(full *node) *node {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	full.busyUntil = now.Add(queueTime)
	next := p.pick(now)
	if next != nil {
		full.inflight--
		full.diverted++
	}
	return next
}

func (p *pool) release(n *node) {
	p.mu.Lock()
	defer p.mu.Unlock()
	n.inflight--
	p.notify()
}
