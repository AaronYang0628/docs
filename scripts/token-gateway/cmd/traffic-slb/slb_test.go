package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func fixture(t *testing.T) (*pool, snapshot) {
	t.Helper()
	c := config{Fleet: strings.Repeat("b", 64), Members: []string{"115", "120"}}
	p, _, err := configure(c)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	at := now.UnixMilli()
	s := snapshot{Fleet: c.Fleet, At: at, Nodes: map[string]sample{
		"115": {At: at, Limit: 24, BudgetKbps: 3000, Weight: 4},
		"120": {At: at, Limit: 24, BudgetKbps: 3000, Weight: 5},
	}}
	if err := p.update(s, now); err != nil {
		t.Fatal(err)
	}
	for _, n := range p.nodes {
		p.health(n, true, now)
	}
	return p, s
}

func TestMembershipAndLocalOnlyRoutes(t *testing.T) {
	c := config{Fleet: strings.Repeat("f", 64), Local: "120", Members: []string{"115", "120", "e04", "e10"}}
	_, routes, err := configure(c)
	if err != nil || routes["115"] != "127.0.0.1:23002" || routes["120"] != "127.0.0.1:19843" ||
		routes["e04"] != "127.0.0.1:23004" || routes["e10"] != "127.0.0.1:23010" {
		t.Fatal("unexpected destination map")
	}
	for _, bad := range []string{"p47", "test", "e02", "120", "203.0.113.1:443", "../"} {
		c.Members[0] = bad
		if _, _, err := configure(c); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
}

func TestPressureHealthDrainAndGeneration(t *testing.T) {
	p, s := fixture(t)
	counts := map[string]int{}
	for range 90 {
		n := p.acquire(t.Context())
		counts[n.id]++
		p.release(n)
	}
	if counts["115"] != 40 || counts["120"] != 50 {
		t.Fatal("wrong serial request weights")
	}
	update := func(id string, active, kbps, weight int) {
		t.Helper()
		s.At++
		m := s.Nodes[id]
		m.At, m.Active, m.TxKbps, m.Weight = s.At, active, kbps, weight
		s.Nodes[id] = m
		if err := p.update(s, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range [][2]int{{24, 0}, {0, 2850}} {
		update("115", tc[0], tc[1], 4)
		for range 12 {
			n := p.acquire(t.Context())
			if n.id != "120" {
				t.Fatal("sent to a saturated member")
			}
			p.release(n)
		}
	}
	update("115", 0, 0, 4)
	p.health(p.nodes[1], false, time.Now())
	held := p.acquire(t.Context())
	if held.id != "115" {
		t.Fatal("unhealthy peer was selected")
	}
	p.health(p.nodes[1], true, time.Now())
	update("115", 1, 0, 0)
	next := p.acquire(t.Context())
	if next.id != "120" || held.inflight != 1 {
		t.Fatal("drain moved an existing request or admitted a new one")
	}
	p.release(held)
	p.release(next)
	stale := s
	stale.Fleet = strings.Repeat("d", 64)
	if p.update(stale, time.Now()) == nil || p.update(s, time.Now().Add(time.Minute)) == nil {
		t.Fatal("stale/foreign state accepted")
	}
	delete(s.Nodes, "115")
	if p.update(s, time.Now()) == nil {
		t.Fatal("partial pool accepted")
	}
	if p.pick(time.Now().Add(time.Minute)) != nil {
		t.Fatal("expired telemetry used")
	}
}

func TestPreferSpareCapacityBeforeWeights(t *testing.T) {
	for _, tc := range []struct {
		name       string
		active, tx int
	}{
		{"concurrency", 18, 0},
		{"bandwidth", 0, 2250},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, s := fixture(t)
			s.At++
			s.Nodes["115"] = sample{At: s.At, Limit: 24, BudgetKbps: 3000, Weight: 90, Active: tc.active, TxKbps: tc.tx}
			s.Nodes["120"] = sample{At: s.At, Limit: 24, BudgetKbps: 3000, Weight: 10}
			if err := p.update(s, time.Now()); err != nil {
				t.Fatal(err)
			}
			// 75% versus idle: even a 9:1 preference must not add work to
			// 115 while 120 can absorb it. Hold all streams between samples.
			for range 16 {
				p.acquire(t.Context())
			}
			if p.nodes[0].inflight != 0 || p.nodes[1].inflight != 16 {
				t.Fatalf("new work 115=%d, 120=%d", p.nodes[0].inflight, p.nodes[1].inflight)
			}
			// 75% versus 66.7%: the configured preference is useful again.
			if got := p.acquire(t.Context()); got == nil || got.id != "115" {
				t.Fatal("weight preference did not resume at similar pressure")
			}
		})
	}
}

func TestSingleHTTP2ConnectionHolds36IndependentStreams(t *testing.T) {
	p, _ := fixture(t)
	release := make(chan struct{})
	var seen sync.Map
	var calls, connections atomic.Int32
	backend := func(id string) *httptest.Server {
		return httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, err := io.ReadAll(r.Body)
			if err != nil || r.Host != publicHost || r.Header.Get("X-Relay-Original-Size") != "" ||
				r.Header.Get("Authorization") != "Bearer fixture" || string(body) != r.URL.RawQuery {
				t.Error("body or headers corrupted")
			}
			if _, duplicate := seen.LoadOrStore(string(body), true); duplicate {
				t.Error("duplicate dispatch")
			}
			calls.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "data: %s\n\n", id)
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-release:
			}
		}))
	}
	a, b := backend("115"), backend("120")
	defer a.Close()
	defer b.Close()
	peers := map[string]string{"115": a.Listener.Addr().String(), "120": b.Listener.Addr().String()}
	front := httptest.NewUnstartedServer(p.handler(publicHost, peers, a.Client().Transport))
	front.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			connections.Add(1)
		}
	}
	front.EnableHTTP2 = true
	front.StartTLS()
	defer front.Close()
	client := front.Client()
	client.Transport.(*http.Transport).MaxConnsPerHost = 1
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	first := make(chan string, 36)
	for i := range 36 {
		wg.Go(func() {
			payload := fmt.Sprintf("id=%d", i)
			r, _ := http.NewRequestWithContext(ctx, "POST", front.URL+"/v1/responses?"+payload, strings.NewReader(payload))
			r.Host = publicHost
			r.Header.Set("Authorization", "Bearer fixture")
			r.Header.Set("X-Relay-Original-Size", "100000")
			res, err := client.Do(r)
			if err != nil {
				first <- "error"
				return
			}
			defer res.Body.Close()
			if res.ProtoMajor != 2 || res.StatusCode != 200 {
				first <- "rejected"
				return
			}
			event, _ := bufio.NewReader(res.Body).ReadString('\n')
			first <- event
			io.Copy(io.Discard, res.Body)
		})
	}
	counts := map[string]int{}
	for range 36 {
		counts[<-first]++
	}
	p.mu.Lock()
	active := p.nodes[0].inflight + p.nodes[1].inflight
	p.mu.Unlock()
	close(release)
	wg.Wait()
	if connections.Load() != 1 || calls.Load() != 36 || active != 36 ||
		counts["data: 115\n"] != 17 || counts["data: 120\n"] != 19 {
		t.Fatalf("connections=%d calls=%d active=%d split=%v", connections.Load(), calls.Load(), active, counts)
	}
}

// Both fronts received the same (still fresh) sample and prefer 120. Neither
// knows how many streams the other has started since that measurement.
func TestTwoFrontsCompetingForOneIdleWorker(t *testing.T) {
	const requests = 36
	var delivered sync.Map
	var full, duplicates atomic.Int32
	hold := make(chan struct{})
	worker := func(id string) *httptest.Server {
		slots := make(chan struct{}, 24)
		s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			default:
				full.Add(1)
				w.Header().Set("Connection", "close")
				w.Header().Set("X-Relay-Admission", "full")
				http.Error(w, "relay busy", 503)
				return
			}
			b, err := io.ReadAll(r.Body)
			if err != nil || string(b) != r.URL.RawQuery || r.Header.Get("Authorization") != "Bearer fixture" {
				t.Error("incomplete or crossed request")
			}
			if _, exists := delivered.LoadOrStore(string(b), id); exists {
				duplicates.Add(1)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintln(w, id)
			w.(http.Flusher).Flush()
			select {
			case <-hold:
			case <-r.Context().Done():
			}
		}))
		t.Cleanup(s.Close)
		return s
	}
	a, b := worker("115"), worker("120")
	peers := map[string]string{"115": a.Listener.Addr().String(), "120": b.Listener.Addr().String()}
	fronts := make([]*httptest.Server, 2)
	var pools []*pool
	for i := range fronts {
		p, s := fixture(t)
		pools = append(pools, p)
		v := s.Nodes["115"]
		s.At++
		v.At, v.TxKbps = s.At, 2650
		s.Nodes["115"] = v
		if err := p.update(s, time.Now()); err != nil {
			t.Fatal(err)
		}
		tr := a.Client().Transport.(*http.Transport).Clone()
		tr.ExpectContinueTimeout = time.Second
		t.Cleanup(tr.CloseIdleConnections)
		fronts[i] = httptest.NewServer(p.handler(publicHost, peers, tr))
		t.Cleanup(fronts[i].Close)
	}
	defer close(hold)
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	results := make(chan string, requests)
	for i := range requests {
		go func() {
			front := fronts[i%2]
			id := fmt.Sprintf("id=%d", i)
			req, _ := http.NewRequestWithContext(ctx, "POST", front.URL+"/v1/responses?"+id, strings.NewReader(id))
			req.Host = publicHost
			req.Header.Set("Authorization", "Bearer fixture")
			res, err := front.Client().Do(req)
			if err != nil {
				results <- "transport error"
				return
			}
			defer res.Body.Close()
			if res.StatusCode != 200 {
				results <- res.Status
				return
			}
			line, _ := bufio.NewReader(res.Body).ReadString('\n')
			results <- strings.TrimSpace(line)
			io.Copy(io.Discard, res.Body)
		}()
	}
	counts := map[string]int{}
	for range requests {
		counts[<-results]++
	}
	var assigned, diverted, rejected uint64
	for _, p := range pools {
		p.mu.Lock()
		for _, n := range p.nodes {
			assigned += n.requests
			diverted += n.diverted
			rejected += n.backend503
		}
		p.mu.Unlock()
	}
	if assigned != requests || diverted != uint64(full.Load()) || rejected != 0 {
		t.Errorf("assigned=%d diverted=%d backend 503=%d", assigned, diverted, rejected)
	}
	if full.Load() == 0 || duplicates.Load() != 0 || counts["120"] != 24 || counts["115"] != 12 {
		t.Fatalf("two-front split=%v, gate full=%d, duplicate payloads=%d", counts, full.Load(), duplicates.Load())
	}
}

func TestBackend503AndLostResponseNeverReplay(t *testing.T) {
	for _, drop := range []bool{false, true} {
		p, _ := fixture(t)
		var calls atomic.Int32
		backend := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			io.Copy(io.Discard, r.Body)
			if drop {
				panic(http.ErrAbortHandler)
			}
			// Even a conflicting header cannot authorize a second upload
			// once the first worker accepted/read the payload.
			w.Header().Set("Connection", "close")
			w.Header().Set(admissionHeader, "full")
			http.Error(w, "upstream busy", 503)
		}))
		defer backend.Close()
		addr := backend.Listener.Addr().String()
		handler := p.handler(publicHost, map[string]string{"115": addr, "120": addr}, backend.Client().Transport)
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/v1/responses", strings.NewReader("payload"))
		r.Host = publicHost
		r.Header.Set("Idempotency-Key", "fixture")
		handler.ServeHTTP(w, r)
		if calls.Load() != 1 || p.rejected != 0 || w.Header().Get(admissionHeader) != "" || (drop && w.Code != 502) ||
			(!drop && (w.Code != 503 || p.nodes[1].backend503 != 1 || w.Body.String() != "upstream busy\n")) {
			t.Fatal("unexpected replay or error attribution")
		}
	}
}

func TestBoundedQueueWakeDeadlineAndCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p, _ := fixture(t)
		var held []*node
		for range 48 {
			held = append(held, p.acquire(t.Context()))
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan *node, queueSize)
		for range queueSize {
			go func() { done <- p.acquire(ctx) }()
		}
		synctest.Wait()
		if p.waiting != queueSize || p.acquire(ctx) != nil || p.rejected != 1 {
			t.Fatal("unbounded waiting")
		}
		p.release(held[0])
		synctest.Wait()
		if n := <-done; n != held[0] {
			t.Fatal("missed release")
		}
		cancel()
		synctest.Wait()
		if p.waiting != 0 || p.rejected != 1 {
			t.Fatal("canceled queue counted as rejection")
		}
		start := time.Now()
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader("never sent"))
		req.Host = publicHost
		p.handler(publicHost, nil, nil).ServeHTTP(w, req)
		if w.Code != 503 || w.Header().Get("Retry-After") != "1" || time.Since(start) != queueTime || p.rejected != 2 {
			t.Fatal("deadline not honored")
		}
	})
}

func TestCancelOneStreamFreesOnlyItsOwnSlot(t *testing.T) {
	p, _ := fixture(t)
	canceled := make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(canceled)
	}))
	defer upstream.Close()
	done := make(chan struct{})
	addr := upstream.Listener.Addr().String()
	h := p.handler(publicHost, map[string]string{"115": addr, "120": addr}, upstream.Client().Transport)
	front := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		h.ServeHTTP(w, r)
	}))
	defer front.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	r, _ := http.NewRequestWithContext(ctx, "GET", front.URL+"/stream", nil)
	r.Host = publicHost
	res, err := front.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if line, err := bufio.NewReader(res.Body).ReadString('\n'); err != nil || line != "data: first\n" {
		t.Fatal("first event buffered")
	}
	cancel()
	for _, ch := range []chan struct{}{canceled, done} {
		select {
		case <-ch:
		case <-time.After(2 * time.Second):
			t.Fatal("stream cancellation failed")
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.nodes[0].inflight+p.nodes[1].inflight != 0 || p.nodes[0].requests+p.nodes[1].requests != 1 {
		t.Fatal("leaked slot or replayed request")
	}
}
