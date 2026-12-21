package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestIndependentControlPaths(t *testing.T) {
	legacy, err := controlSocket("", "/var/lib/token-secondary-limit")
	if err != nil || legacy != "/run/token-secondary-control/limit.sock" {
		t.Fatal("existing origin control path changed")
	}
	wrq, err := controlSocket("wrq", "/var/lib/token-wrq-limit")
	if err != nil || wrq != "/run/token-secondary-control/limit-wrq.sock" {
		t.Fatal("missing independent control socket")
	}
	for _, id := range []string{"p47", "e04", "e05", "e10", "e99"} {
		socket, err := controlSocket(id, "/var/lib/token-"+id+"-limit")
		if err != nil || socket != "/run/token-secondary-control/limit-"+id+".sock" {
			t.Fatalf("incorrect pairing for %s", id)
		}
	}
	for _, pair := range [][2]string{
		{"wrq", "/var/lib/token-secondary-limit"}, {"", "/var/lib/token-wrq-limit"},
		{"other", "/var/lib/token-wrq-limit"},
		{"p47", "/var/lib/token-secondary-limit"}, {"wrq", "/var/lib/token-p47-limit"},
		{"e04", "/var/lib/token-e05-limit"}, {"e03", "/var/lib/token-e03-limit"},
		{"e+5", "/var/lib/token-e+5-limit"}, {"e/5", "/var/lib/token-e/5-limit"},
	} {
		if _, err := controlSocket(pair[0], pair[1]); err == nil {
			t.Fatal("misconfigured node accepted")
		}
	}
}

func TestBoundedBrowserBurst(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var g admission
		for range 12 {
			g.enter()
		}
		if g.admit(httptest.NewRequest("POST", "/v1/messages", nil)) {
			t.Fatal("inference bypassed capacity")
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan bool, maxWaiting)
		for range maxWaiting {
			go func() {
				done <- g.admit(httptest.NewRequestWithContext(ctx, "GET", "/assets/site.js", nil))
			}()
		}
		synctest.Wait()
		before := time.Now()
		if g.admit(httptest.NewRequest("GET", "/", nil)) || time.Since(before) != 0 {
			t.Fatal("queue depth not bounded")
		}
		g.leave()
		synctest.Wait()
		if len(done) != 1 || !<-done || g.snapshot().Active != 12 {
			t.Fatal("one free slot should serve exactly one waiting request")
		}
		cancel()
		synctest.Wait()
		if g.waiting != 0 || g.snapshot().Active != 12 {
			t.Fatal("canceled waiters leaked")
		}
		before = time.Now()
		if g.admit(httptest.NewRequest("HEAD", "/", nil)) || time.Since(before) != 500*time.Millisecond {
			t.Fatal("unbounded browser wait")
		}
	})
}

func TestLimitSyncAndDrain(t *testing.T) {
	edgeID, originID := identity(t, "relay-edge.internal"), identity(t, controlHost)
	roots := x509.NewCertPool()
	roots.AddCert(edgeID.Leaf)
	roots.AddCert(originID.Leaf)
	var edge, origin counters
	origin.gate.path = filepath.Join(t.TempDir(), "limit.json")
	private := httptest.NewUnstartedServer(relay(site, "", false, nil, &origin))
	private.TLS = originTLS(roots)
	private.TLS.Certificates = []tls.Certificate{originID}
	private.StartTLS()
	defer private.Close()
	link := linkTransport(private.Listener.Addr().String(), "", clientTLS(true, site, roots, edgeID))
	defer link.CloseIdleConnections()
	if origin.gate.change(16, 1) != 409 {
		t.Fatal("write allowed before ack")
	}
	syncPair := func() {
		edge.gate.syncOnce(link)
		edge.gate.syncOnce(link)
		if !origin.gate.snapshot().Synced || edge.gate.snapshot().setting != origin.gate.snapshot().setting {
			t.Fatal("failed to sync")
		}
	}
	syncPair()
	if origin.gate.change(25, 1) != 400 || origin.gate.change(16, 1) != 202 || origin.gate.snapshot().Synced {
		t.Fatal("invalid limit transition")
	}
	syncPair()
	if origin.gate.change(12, 1) != 409 {
		t.Fatal("stale revision accepted")
	}
	for range 16 {
		if !edge.gate.enter() {
			t.Fatal("raised limit not applied")
		}
	}
	if origin.gate.change(8, 2) != 202 {
		t.Fatal("cannot lower limit")
	}
	syncPair()
	if edge.gate.snapshot().Active != 16 {
		t.Fatal("in-flight requests interrupted")
	}
	for range 9 {
		if edge.gate.enter() {
			t.Fatal("new work before drain")
		}
		edge.gate.leave()
	}
	if !edge.gate.enter() || edge.gate.snapshot().Peak != 16 {
		t.Fatal("admission did not recover or lost peak")
	}
	var persisted setting
	raw, err := os.ReadFile(origin.gate.path)
	if err != nil || json.Unmarshal(raw, &persisted) != nil || persisted != (setting{8, 3}) {
		t.Fatal("incorrect persistence")
	}
	if origin.requests.Load() != 0 {
		t.Fatal("private sync counted as public traffic")
	}
	origin.gate.mu.Lock()
	origin.gate.ack = time.Now().Add(-time.Minute)
	origin.gate.mu.Unlock()
	if origin.gate.change(10, 3) != 409 {
		t.Fatal("stale link accepted")
	}
}

func TestDistinctGatewayErrors(t *testing.T) {
	app := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer app.Close()
	var edge, origin counters
	mid := httptest.NewTLSServer(relay(site, app.Listener.Addr().String(), false, app.Client().Transport, &origin))
	defer mid.Close()
	h := relay(site, mid.Listener.Addr().String(), true, mid.Client().Transport, &edge)
	check := func(host string, want int) {
		r := httptest.NewRequest("GET", "/limit", nil)
		r.Host = host
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("got status %d", w.Code)
		}
	}
	check(controlHost, 421)
	check(site, 503)
	for _, g := range []*admission{&origin.gate, &edge.gate} {
		for range 12 {
			if !g.enter() {
				t.Fatal("unexpected rejection")
			}
		}
		check(site, 503)
		for range 12 {
			g.leave()
		}
	}
	if origin.upstream.Load() != 1 || edge.upstream.Load() != 0 || origin.rejected.Load() != 1 ||
		edge.rejected.Load() != 1 || edge.failures.Load()+origin.failures.Load() != 0 {
		t.Fatal("mixed 503 causes")
	}
}

// Exercise the upper bound with fully decoded uploads held by a slow backend.
func TestMaximumRelayLoad(t *testing.T) {
	if os.Getenv("RELAY_LOAD_TEST") != "1" {
		t.Skip("isolated memory check")
	}
	hold := make(chan struct{})
	started := make(chan struct{}, maxLimit)
	app := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n, err := io.Copy(io.Discard, r.Body); err != nil || n != maxBody {
			t.Error("upload length mismatch")
		}
		started <- struct{}{}
		<-hold
		w.WriteHeader(204)
	}))
	defer app.Close()
	var edge, origin counters
	origin.gate.current = setting{maxLimit, 1}
	edge.gate.current = origin.gate.current
	mid := httptest.NewTLSServer(relay(site, app.Listener.Addr().String(), false, app.Client().Transport, &origin))
	defer mid.Close()
	h := relay(site, mid.Listener.Addr().String(), true, mid.Client().Transport, &edge)
	body := `{"data":"` + strings.Repeat("x", maxBody-11) + `"}`
	done := make(chan int, maxLimit)
	for range maxLimit {
		go func() {
			r := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(body))
			r.Host = site
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			done <- w.Code
		}()
	}
	timeout := time.After(time.Minute)
	for range maxLimit {
		select {
		case <-started:
		case code := <-done:
			close(hold)
			t.Fatalf("early %d", code)
		case <-timeout:
			close(hold)
			t.Fatal("timeout")
		}
	}
	close(hold)
	for range maxLimit {
		if <-done != 204 {
			t.Fatal("unexpected status")
		}
	}
	if edge.encoded.Load() != maxLimit || origin.gate.snapshot().Peak != maxLimit {
		t.Fatal("capacity not exercised")
	}
}
