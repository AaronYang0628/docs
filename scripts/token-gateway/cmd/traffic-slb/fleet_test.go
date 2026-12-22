package main

import (
	"context"
	"crypto/tls"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func readyCode(p *pool) int {
	w := httptest.NewRecorder()
	p.readiness(w, nil)
	return w.Code
}

func TestBusyDoesNotBypassOrResurrectAWorker(t *testing.T) {
	p, s := fixture(t)
	now := time.Now()
	for _, n := range p.nodes {
		p.recordProbe(n, false, true, now)
	}
	if readyCode(p) != 503 {
		t.Fatal("unconfirmed busy was treated as healthy")
	}
	for k, m := range s.Nodes {
		m.At, m.Active = s.At+1, m.Limit
		s.Nodes[k] = m
	}
	s.At++
	if err := p.update(s, now); err != nil {
		t.Fatal(err)
	}
	for _, n := range p.nodes {
		p.recordProbe(n, false, true, now)
	}
	if readyCode(p) != 503 {
		t.Fatal("busy alone revived a failed probe")
	}
	for _, n := range p.nodes {
		p.health(n, true, now)
		p.recordProbe(n, false, true, now)
	}
	if readyCode(p) != 200 || p.pick(now) != nil {
		t.Fatal("capacity must neither bypass nor route")
	}
	for _, n := range p.nodes {
		p.recordProbe(n, false, false, now)
	}
	if readyCode(p) != 503 {
		t.Fatal("lost path hidden by earlier saturation")
	}
}

func TestFleetExpansionAndWithdrawal(t *testing.T) {
	for _, count := range []int{3, 4, 10} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			ids := []string{"47", "115", "120"}
			for i := 4; i <= count; i++ {
				ids = append(ids, fmt.Sprintf("e%02d", i))
			}
			c := config{Fleet: strings.Repeat("a", 64), Members: ids, Local: "115"}
			p, peers, err := configure(c)
			if err != nil || peers["47"] != "127.0.0.1:23001" || peers["115"] != "127.0.0.1:19843" {
				t.Fatal("bad primary or local route")
			}
			now := time.Now()
			s := snapshot{Fleet: c.Fleet, At: now.UnixMilli(), Nodes: map[string]sample{}}
			for _, id := range ids {
				s.Nodes[id] = sample{At: s.At, Weight: 1, Limit: 24, BudgetKbps: 3000}
			}
			if p.update(s, now) != nil || readyCode(p) != 503 {
				t.Fatal("must wait for direct probes")
			}
			for _, n := range p.nodes {
				p.health(n, true, now)
			}
			selected := map[string]bool{}
			for range count {
				n := p.pick(now)
				selected[n.id] = true
			}
			if len(selected) != count || readyCode(p) != 200 {
				t.Fatal("not all healthy members served")
			}
			s.At++
			last := ids[count-1]
			v := s.Nodes[last]
			v.Weight = 0
			s.Nodes[last] = v
			if p.update(s, now) != nil || p.nodes[count-1].inflight != 1 {
				t.Fatal("drain interrupted an existing request")
			}
			for range count * 2 {
				if n := p.pick(now); n == nil || n.id == last {
					t.Fatal("drained member selected")
				}
			}
			delete(s.Nodes, last)
			s.At++
			if p.update(s, now) == nil {
				t.Fatal("partial membership change accepted")
			}
			p.at = now.Add(-time.Minute).UnixMilli()
			if readyCode(p) != 503 || p.pick(now) != nil {
				t.Fatal("failed to signal bypass on stale state")
			}
		})
	}
}

// Opt-in. Only the fixed health path is forwarded over pre-established
// private loopback connections. No public listener or authentication data.
func TestDirectedHealthDispatch(t *testing.T) {
	path := os.Getenv("SLB_HEALTH_STATE")
	if path == "" {
		t.Skip("isolated live-path check")
	}
	var s snapshot
	if readJSON(path, &s) != nil {
		t.Fatal("state unavailable")
	}
	ids := []string{"47", "115", "120"}
	p, peers, err := configure(config{Fleet: s.Fleet, Members: ids})
	if err != nil || p.update(s, time.Now()) != nil {
		t.Fatal("invalid state")
	}
	tr := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, ServerName: publicHost}}
	defer tr.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(context.Background(), 24*time.Second)
	defer cancel()
	for _, n := range p.nodes {
		if !probe(ctx, peers[n.id], tr) {
			t.Fatalf("health failed: %s", n.id)
		}
	}
	handler := p.handler(publicHost, peers, tr)
	for _, only := range ids {
		for _, n := range p.nodes {
			p.health(n, n.id == only, time.Now())
		}
		w := httptest.NewRecorder()
		r := httptest.NewRequestWithContext(ctx, "GET", "/health", nil)
		r.Host = publicHost
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("isolated route %s: %d", only, w.Code)
		}
	}
	for _, n := range p.nodes {
		if n.requests != 1 || n.failures != 0 || n.inflight != 0 {
			t.Fatalf("unexpected routing metrics for %s", n.id)
		}
		t.Logf("%s: verified TLS health dispatch and slot release", n.id)
	}
}
