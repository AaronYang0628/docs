package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const site = "gateway.example.invalid"

// Certificates exist only for the lifetime of local loopback test servers.
func identity(t *testing.T, name string) tls.Certificate {
	t.Helper()
	pub, secret, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{DNSNames: []string{name}, SerialNumber: big.NewInt(1),
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, leaf, leaf, pub, secret)
	if err != nil {
		t.Fatal(err)
	}
	crt, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: secret, Leaf: crt}
}

func TestRelay(t *testing.T) {
	var calls atomic.Int32
	var edgeStats, originStats counters
	started := make(chan struct{})
	canceled := make(chan struct{})
	app := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path == "/stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: hello\n\n")
			w.(http.Flusher).Flush()
			close(started)
			select {
			case <-r.Context().Done():
				close(canceled)
			case <-time.After(4 * time.Second):
			}
			return
		}
		if r.Host != site || r.Header.Get("Authorization") != "Bearer fixture" ||
			r.Header.Get("X-Api-Key") != "test" || r.Header.Get("Anthropic-Version") != "fixture" ||
			r.Header.Get(framing) != "" || r.Header.Get("X-Forwarded-For") != "127.0.0.1" ||
			r.URL.RawQuery != "opt=a%2Bb" {
			t.Error("incorrect header or URL forwarding")
		}
		b, err := io.ReadAll(r.Body)
		if err != nil || int64(len(b)) != r.ContentLength {
			t.Error("incorrect decoded length")
		}
		w.Header().Set("X-Received-Encoding", r.Header.Get("Content-Encoding"))
		w.Header().Set("X-Request-ID", "fixture")
		w.WriteHeader(201)
		w.Write(b)
	}))
	defer app.Close()

	edgeID, originID := identity(t, "relay-edge.internal"), identity(t, "relay-origin.internal")
	roots := x509.NewCertPool()
	roots.AddCert(edgeID.Leaf)
	roots.AddCert(originID.Leaf)
	origin := httptest.NewUnstartedServer(relay(site, strings.TrimPrefix(app.URL, "https://"), false, app.Client().Transport, &originStats))
	origin.TLS = originTLS(roots)
	origin.TLS.Certificates = []tls.Certificate{originID}
	origin.StartTLS()
	defer origin.Close()
	link := &http.Transport{TLSClientConfig: clientTLS(true, site, roots, edgeID)}
	defer link.CloseIdleConnections()
	edge := httptest.NewTLSServer(relay(site, strings.TrimPrefix(origin.URL, "https://"), true, link, &edgeStats))
	defer edge.Close()

	send := func(client *http.Client, uri string, b []byte, encoding string) (*http.Response, []byte) {
		t.Helper()
		r, err := http.NewRequest("POST", uri+"?opt=a%2Bb", bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		r.Host = site
		r.Header.Set("Content-Type", "application/json; charset=utf-8")
		r.Header.Set("Authorization", "Bearer fixture")
		r.Header.Set("X-Api-Key", "test")
		r.Header.Set("Anthropic-Version", "fixture")
		r.Header.Set("X-Forwarded-For", "192.0.2.1")
		r.Header.Set(framing, "600000")
		if encoding != "" {
			r.Header.Set("Content-Encoding", encoding)
		}
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		return resp, data
	}

	large := []byte(`{"data":"` + strings.Repeat("fixture\\n", 48000) + `"}`)
	for _, tc := range []struct {
		path, encoding string
		data           []byte
	}{
		{"/v1/chat/completions", "", large},
		{"/v1/messages", "", large},
		{"/v1/responses", "", large},
		{"/v1/responses", "", []byte(`{"small":true}`)},
		{"/api/settings", "", large},
		{"/v1/messages", "gzip", large},
	} {
		resp, data := send(edge.Client(), edge.URL+tc.path, tc.data, tc.encoding)
		if resp.StatusCode != 201 || !bytes.Equal(data, tc.data) || resp.Header.Get("X-Received-Encoding") != tc.encoding ||
			resp.Header.Get("X-Request-ID") != "fixture" {
			t.Fatal("body, status or headers changed", tc.path, resp.StatusCode)
		}
	}
	if edgeStats.encoded.Load() != 3 || edgeStats.plain.Load() != uint64(len(large))*3 ||
		edgeStats.wire.Load() == 0 || edgeStats.wire.Load() >= edgeStats.plain.Load() {
		t.Fatal("unexpected compression metrics")
	}
	// Malformed framed bytes must never reach the application.
	resp, _ := send(&http.Client{Transport: link}, origin.URL+"/v1/messages", []byte("bad frame"), "zstd")
	if resp.StatusCode != 400 || calls.Load() != 6 {
		t.Fatal("malformed envelope accepted or request replayed")
	}
	// Check the exact threshold across both TLS hops, including the former
	// minimum while an older edge is still paired with the upgraded origin.
	for _, tc := range []struct {
		size int
		want uint64
	}{
		{32767, 0}, {32768, 1}, {32769, 1}, {65536, 1}, {131072, 1},
	} {
		body := append([]byte(`{}`), bytes.Repeat([]byte(" "), tc.size-2)...)
		before := edgeStats.encoded.Load()
		resp, got := send(edge.Client(), edge.URL+"/v1/responses", body, "")
		if resp.StatusCode != 201 || !bytes.Equal(got, body) || edgeStats.encoded.Load()-before != tc.want {
			t.Fatalf("unexpected compression or payload at %d bytes: HTTP %d", tc.size, resp.StatusCode)
		}
	}
	bad := clientTLS(true, site, roots, edgeID)
	bad.Certificates = nil
	if r, err := (&http.Client{Transport: &http.Transport{TLSClientConfig: bad}}).Get(origin.URL); err == nil {
		r.Body.Close()
		t.Fatal("unauthenticated link accepted")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", edge.URL+"/stream", nil)
	req.Host = site
	resp, err := edge.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	buf := make([]byte, 13)
	if _, err := io.ReadFull(resp.Body, buf); err != nil || string(buf) != "data: hello\n\n" {
		t.Fatal("first event buffered or lost")
	}
	<-started
	cancel()
	select {
	case <-canceled:
	case <-time.After(time.Second):
		t.Fatal("client cancellation did not propagate")
	}
}

func TestEdgeAdmissionBeforeUpload(t *testing.T) {
	var calls, continued atomic.Int32
	var edge, origin counters
	payload := strings.Repeat("fixture", 6000)
	app := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		b, err := io.ReadAll(r.Body)
		if err != nil || string(b) != payload || r.Header.Get(admissionHeader) != "" || r.Header.Get("Expect") != "" {
			t.Error("wrong payload or internal handshake leaked upstream")
		}
		w.Header().Set(admissionHeader, "full")
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer app.Close()
	mid := httptest.NewTLSServer(relay(site, app.Listener.Addr().String(), false, app.Client().Transport, &origin))
	defer mid.Close()
	server := httptest.NewTLSServer(relay(site, mid.Listener.Addr().String(), true, mid.Client().Transport, &edge))
	defer server.Close()
	tr := server.Client().Transport.(*http.Transport).Clone()
	tr.ExpectContinueTimeout = 2 * time.Second
	defer tr.CloseIdleConnections()
	send := func() *http.Response {
		t.Helper()
		trace := &httptrace.ClientTrace{Got100Continue: func() { continued.Add(1) }}
		ctx := httptrace.WithClientTrace(t.Context(), trace)
		r, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/v1/responses", strings.NewReader(payload))
		r.Host = site
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Expect", "100-continue")
		r.Header.Set(admissionHeader, "check")
		res, err := tr.RoundTrip(r)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 503 {
			t.Fatalf("unexpected status %d", res.StatusCode)
		}
		return res
	}
	for edge.gate.enter() {
	}
	full := send()
	if !full.Close || full.Header.Get(admissionHeader) != "full" || continued.Load() != 0 || calls.Load() != 0 {
		t.Fatal("full edge did not decline before accepting the upload")
	}
	edge.gate.leave()
	busy := send()
	if busy.Header.Get(admissionHeader) != "" || continued.Load() != 1 || calls.Load() != 1 || edge.encoded.Load() != 1 {
		t.Fatal("application 503 confused with early admission rejection")
	}
}

func TestRejectPublicPeer(t *testing.T) {
	for _, addr := range []string{"example.invalid:443", "192.0.2.2:8443", "[::]:443", "127.0.0.1:0"} {
		if private(addr) {
			t.Fatal("allowed non-private destination")
		}
	}
	if !private(net.JoinHostPort("127.0.0.1", "443")) {
		t.Fatal("loopback destination rejected")
	}
}

func TestDashboardAndWebSocket(t *testing.T) {
	backend := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/oauth/google/callback":
			if r.Host != site || r.URL.RawQuery != "state=mock%2Bstate" || r.Header.Get("Cookie") != "test=mock" {
				t.Error("lost application context on callback")
			}
			http.SetCookie(w, &http.Cookie{Name: "result", Value: "mock", Secure: true, HttpOnly: true})
			http.Redirect(w, r, "/dashboard", http.StatusFound)
		case "/v1/realtime":
			if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
				t.Error("upgrade header missing")
				return
			}
			conn, rw, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n")
			_, _ = rw.Write([]byte{0x81, 2, 'o', 'k'})
			_ = rw.Flush()
			_, _ = rw.ReadByte()
		default:
			t.Error("unexpected route")
		}
	}))
	defer backend.Close()
	// The mTLS handshake is covered by TestRelay. Here exercise HTTP Upgrade
	// and callback behavior through two ordinary loopback TLS hops.
	front := backend
	for _, edge := range []bool{false, true} {
		front = httptest.NewTLSServer(relay(site, front.Listener.Addr().String(), edge, front.Client().Transport, &counters{}))
		defer front.Close()
	}
	client := front.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Timeout = 3 * time.Second
	r, _ := http.NewRequest("GET", front.URL+"/api/v1/auth/oauth/google/callback?state=mock%2Bstate", nil)
	r.Host = site
	r.AddCookie(&http.Cookie{Name: "test", Value: "mock"})
	resp, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 302 || resp.Header.Get("Location") != "/dashboard" || len(resp.Cookies()) != 1 ||
		!resp.Cookies()[0].Secure || !resp.Cookies()[0].HttpOnly {
		t.Fatal("callback response modified")
	}
	r, _ = http.NewRequest("GET", front.URL+"/v1/realtime", nil)
	r.Host = site
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Upgrade", "websocket")
	r.Header.Set("Sec-WebSocket-Version", "13")
	r.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	resp, err = client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := bufio.NewReader(resp.Body).Peek(4)
	if err != nil || resp.StatusCode != 101 || !bytes.Equal(data, []byte{0x81, 2, 'o', 'k'}) {
		t.Fatal("upgraded stream not forwarded")
	}
}
