package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// All probes run against disposable loopback services, never a deployed host.
func TestIndependentRoutesAndConcurrency(t *testing.T) {
	payload := []byte(`{"input":"` + strings.Repeat("abcdef", 64000) + `"}`)
	var delivered atomic.Int32
	app := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != site || r.Header.Get(framing) != "" {
			http.Error(w, "bad request", 400)
			return
		}
		switch r.URL.Path {
		case "/":
			if r.Header.Get("Accept") == "text/html" {
				w.Header().Set("Content-Type", "text/html")
				io.WriteString(w, "<html data-helper></html>")
				return
			}
		case "/_helper/healthz", "/api/v1/settings/public", "/health":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"ok":true}`)
			return
		case "/api/v1/auth/login", "/v1/models":
			w.Header().Set("WWW-Authenticate", "Bearer")
			w.WriteHeader(http.StatusUnauthorized)
			return
		case "/v1/responses":
			raw, err := io.ReadAll(r.Body)
			if err == nil && bytes.Equal(payload, raw) && r.Header.Get("Content-Encoding") == "" {
				delivered.Add(1)
				w.Header().Set("X-Request-ID", r.Header.Get("X-Request-ID"))
				w.WriteHeader(204)
				return
			}
		}
		w.WriteHeader(400)
	}))
	defer app.Close()
	var stats, origin counters
	front := app
	for _, edge := range []bool{false, true} {
		role := &origin
		if edge {
			role = &stats
		}
		front = httptest.NewTLSServer(relay(site, front.Listener.Addr().String(), edge, front.Client().Transport, role))
		defer front.Close()
	}
	client := front.Client()
	client.Timeout = 10 * time.Second
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/", 200}, {"GET", "/_helper/healthz", 200},
		{"GET", "/api/v1/settings/public", 200}, {"GET", "/health", 200},
		{"POST", "/api/v1/auth/login", 401}, {"GET", "/v1/models", 401},
	} {
		r, _ := http.NewRequest(tc.method, front.URL+tc.path, nil)
		r.Host = site
		r.Header.Set("Accept", "text/html")
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if err != nil || resp.StatusCode != tc.code ||
			(tc.code == 401 && resp.Header.Get("WWW-Authenticate") != "Bearer") ||
			(tc.code == 200 && bytes.Contains(b, []byte("data-helper")) != (tc.path == "/")) {
			t.Fatalf("unexpected response for %s", tc.path)
		}
	}
	for _, bad := range []string{"wrong.invalid", site + ":444", site + ".elsewhere"} {
		r, _ := http.NewRequest("GET", front.URL+"/health", nil)
		r.Host = bad
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 421 {
			t.Fatal("unrecognized Host accepted")
		}
	}
	var group sync.WaitGroup
	for i := range 8 {
		group.Add(1)
		go func() {
			defer group.Done()
			id := fmt.Sprintf("test-%d", i)
			r, _ := http.NewRequest("POST", front.URL+"/v1/responses", bytes.NewReader(payload))
			r.Host = site
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-Request-ID", id)
			resp, err := client.Do(r)
			if err != nil {
				t.Error(err)
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 204 || resp.Header.Get("X-Request-ID") != id {
				t.Error("concurrent request failed or crossed streams")
			}
		}()
	}
	group.Wait()
	if delivered.Load() != 8 || stats.encoded.Load() != 8 {
		t.Fatal("upload loss or replay")
	}
}

func TestFailedInferenceNotReplayed(t *testing.T) {
	var primaryCalls, backupCalls atomic.Int32
	primary := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
			return
		}
		primaryCalls.Add(1)
		// Lose the response after accepting a potentially billable upload.
		panic(http.ErrAbortHandler)
	}))
	defer primary.Close()
	backup := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		backupCalls.Add(1)
		io.Copy(io.Discard, r.Body)
		w.WriteHeader(204)
	}))
	defer backup.Close()
	mainAddr := primary.Listener.Addr().String()
	roots := x509.NewCertPool()
	roots.AddCert(primary.Certificate())
	roots.AddCert(backup.Certificate())
	link := linkTransport(mainAddr, backup.Listener.Addr().String(),
		&tls.Config{RootCAs: roots, ServerName: "example.com", MinVersion: tls.VersionTLS12})
	defer link.CloseIdleConnections()
	h := relay(site, mainAddr, true, link, &counters{})
	send := func() int {
		r := httptest.NewRequest("POST", "/v1/chat/completions", strings.NewReader(strings.Repeat("x", threshold)))
		r.Host = site
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", "fixture")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec.Code
	}
	if send() != 502 || primaryCalls.Load() != 1 || backupCalls.Load() != 0 {
		t.Fatal("unexpected retry after upload")
	}
	primary.Close()
	if send() != 204 || primaryCalls.Load() != 1 || backupCalls.Load() != 1 {
		t.Fatal("failed to fall back on a new request after TCP dial failure")
	}
}

func TestFrameFailures(t *testing.T) {
	valid := bytes.Repeat([]byte("x"), threshold)
	body := encode(io.NopCloser(bytes.NewReader(valid)), threshold, &counters{})
	encoded, err := io.ReadAll(body)
	body.Close()
	if err != nil {
		t.Fatal(err)
	}
	damaged := bytes.Clone(encoded)
	damaged[len(damaged)-1] ^= 1
	for _, frame := range [][]byte{damaged, encoded[:len(encoded)-1], bytes.Repeat(encoded, 2)} {
		r := httptest.NewRequest("POST", "/v1/messages", bytes.NewReader(frame))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Content-Encoding", "zstd")
		r.Header.Set(framing, fmt.Sprint(threshold))
		if decode(r) == nil {
			t.Fatal("corrupt, partial or overlong frame accepted")
		}
	}
}
