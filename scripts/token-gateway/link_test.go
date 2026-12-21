package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Opt-in two-process validation, using only dedicated candidate link identities.
// Neither side has a production HTTP destination. The reserved .invalid Host
// also prevents the ordinary origin from accepting fixture requests.
func TestPrivateLink(t *testing.T) {
	side := os.Getenv("CANDIDATE_LINK_TEST")
	if side == "" {
		t.Skip("requires a pair of isolated candidate test units")
	}
	dir := os.Getenv("CREDENTIALS_DIRECTORY")
	if dir == "" || (side != "origin" && side != "edge") {
		t.Fatal("invalid test configuration")
	}
	identity, err := tls.LoadX509KeyPair(filepath.Join(dir, "cert"), filepath.Join(dir, "key"))
	if err != nil {
		t.Fatal("no candidate identity")
	}
	roots := pool(filepath.Join(dir, "ca"))
	address, backup := "127.0.0.1:19841", "127.0.0.1:19845"
	switch instance := os.Getenv("CANDIDATE_LINK_INSTANCE"); instance {
	case "":
	case "wrq":
		address, backup = "127.0.0.1:19851", "127.0.0.1:19855"
	case "p47":
		address, backup = "127.0.0.1:19861", "127.0.0.1:19865"
	default:
		slot, ok := fleetSlot(instance)
		if !ok {
			t.Fatal("unknown candidate test pair")
		}
		base := 21000 + 10*slot
		address, backup = fmt.Sprintf("127.0.0.1:%d", base+1), fmt.Sprintf("127.0.0.1:%d", base+5)
	}
	var stats counters
	if side == "origin" {
		var canceled, dropped atomic.Int32
		mock := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != site || r.Header.Get("Content-Encoding") != "" || r.Header.Get(framing) != "" {
				w.WriteHeader(400)
				return
			}
			switch r.URL.Path {
			case "/health":
				w.Header().Set("X-Private-Fixture", "loopback-only")
				w.WriteHeader(204)
			case "/result":
				if canceled.Load() == 1 && dropped.Load() == 1 {
					w.WriteHeader(204)
				} else {
					w.WriteHeader(409)
				}
			case "/v1/responses", "/v1/chat/completions", "/v1/messages":
				h := sha256.New()
				if _, err := io.Copy(h, r.Body); err != nil {
					w.WriteHeader(400)
					return
				}
				switch r.Header.Get("X-Fixture-Mode") {
				case "drop":
					dropped.Add(1)
					panic(http.ErrAbortHandler)
				case "stream":
					w.Header().Set("Content-Type", "text/event-stream")
					io.WriteString(w, "data: fixture\n\n")
					w.(http.Flusher).Flush()
					select {
					case <-r.Context().Done():
						canceled.Add(1)
					case <-time.After(5 * time.Second):
					}
				default:
					w.Header().Set("X-Fixture-Hash", fmt.Sprintf("%x", h.Sum(nil)))
					w.WriteHeader(204)
				}
			default:
				w.WriteHeader(404)
			}
		}))
		defer mock.Close()
		cfg := originTLS(roots)
		cfg.Certificates = []tls.Certificate{identity}
		listener, err := net.Listen("tcp4", address)
		if err != nil {
			t.Fatal("candidate port not reserved for validation")
		}
		srv := http.Server{Handler: relay(site, mock.Listener.Addr().String(), false, mock.Client().Transport, &stats),
			TLSConfig: cfg, ReadHeaderTimeout: 5 * time.Second}
		time.AfterFunc(150*time.Second, func() { srv.Close() })
		if err := srv.ServeTLS(listener, "", ""); err != http.ErrServerClosed {
			t.Fatal("fixture stopped unexpectedly")
		}
		return
	}
	cfg := clientTLS(true, site, roots, identity)
	// Check the private fixture on both paths before uploading even fake data.
	for _, addr := range []string{address, backup} {
		tr := linkTransport(addr, "", cfg)
		r, _ := http.NewRequest("GET", "https://"+addr+"/health", nil)
		r.Host = site
		resp, err := (&http.Client{Transport: tr, Timeout: 8 * time.Second}).Do(r)
		if err != nil {
			t.Fatal("private handshake failed")
		}
		resp.Body.Close()
		tr.CloseIdleConnections()
		if resp.StatusCode != 204 || resp.Header.Get("X-Private-Fixture") != "loopback-only" {
			t.Fatal("refusing to send data to an unrecognized receiver")
		}
	}
	link := linkTransport(address, backup, cfg)
	defer link.CloseIdleConnections()
	edge := httptest.NewTLSServer(relay(site, address, true, link, &stats))
	defer edge.Close()
	client := edge.Client()
	client.Timeout = 20 * time.Second
	request := func(ctx context.Context, path, mode string, data []byte) (*http.Response, error) {
		r, _ := http.NewRequestWithContext(ctx, "POST", edge.URL+path, bytes.NewReader(data))
		r.Host = site
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Fixture-Mode", mode)
		return client.Do(r)
	}
	var group sync.WaitGroup
	for i := range 6 {
		group.Add(1)
		go func() {
			defer group.Done()
			body := []byte(fmt.Sprintf(`{"case":%d,"input":"%s"}`, i, strings.Repeat("sample text only ", 24000+i)))
			resp, err := request(context.Background(), []string{"/v1/responses", "/v1/messages", "/v1/chat/completions"}[i%3], "", body)
			if err != nil {
				t.Error("concurrent upload failed")
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 204 || resp.Header.Get("X-Fixture-Hash") != fmt.Sprintf("%x", sha256.Sum256(body)) {
				t.Error("upload integrity mismatch")
			}
		}()
	}
	group.Wait()
	if stats.encoded.Load() != 6 || stats.wire.Load() >= stats.plain.Load() {
		t.Fatal("link compression not verified")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	resp, err := request(ctx, "/v1/responses", "stream", []byte("{}"))
	if err != nil {
		t.Fatal("SSE stream unavailable")
	}
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	cancel()
	resp.Body.Close()
	if err != nil || line != "data: fixture\n" {
		t.Fatal("unexpected SSE event")
	}
	resp, err = request(context.Background(), "/v1/messages", "drop", bytes.Repeat([]byte("x"), threshold))
	if err != nil {
		t.Fatal("lost upstream response was not surfaced")
	}
	resp.Body.Close()
	if resp.StatusCode != 502 {
		t.Fatal("upstream failure status changed")
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		result, _ := http.NewRequest("GET", edge.URL+"/result", nil)
		result.Host = site
		resp, err = client.Do(result)
		if err != nil {
			t.Fatal("fixture state unavailable")
		}
		resp.Body.Close()
		if resp.StatusCode == 204 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("cancellation or non-replay assertion failed")
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Logf("verified two private paths, six concurrent uploads, SSE cancellation, non-replay: plain=%d wire=%d", stats.plain.Load(), stats.wire.Load())
}
