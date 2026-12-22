package main

// Opt-in, disposable local network. The client and gateways only dial
// loopback, with fresh test identities and a synthetic application.
import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type lab struct {
	t            *testing.T
	dir, bin, ca string
	root         *x509.Certificate
	key          ed25519.PrivateKey
	roots        *x509.CertPool
	serial       int64
}

func (l *lab) save(name, kind string, der []byte) string {
	path := filepath.Join(l.dir, name)
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0600); err != nil {
		l.t.Fatal(err)
	}
	return path
}

func (l *lab) issue(name string) (string, string) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		l.t.Fatal(err)
	}
	l.serial++
	tpl := &x509.Certificate{SerialNumber: big.NewInt(l.serial), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, DNSNames: []string{name},
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	if l.root == nil {
		tpl.IsCA = true
		tpl.BasicConstraintsValid = true
		tpl.KeyUsage |= x509.KeyUsageCertSign
		l.root, l.key = tpl, key
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, l.root, pub, l.key)
	if err != nil {
		l.t.Fatal(err)
	}
	priv, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		l.t.Fatal(err)
	}
	return l.save(name+".pem", "CERTIFICATE", der), l.save(name+".key", "PRIVATE KEY", priv)
}

func (l *lab) start(mode, peer string) string {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		l.t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	name := "relay-origin.internal"
	if mode == "edge" {
		name = publicHost
	}
	args := []string{"-mode", mode, "-host", publicHost, "-listen", addr, "-peer", peer, "-link-ca", l.ca,
		"-cert", filepath.Join(l.dir, name+".pem"), "-key", filepath.Join(l.dir, name+".key")}
	if mode == "edge" {
		args = append(args, "-client-cert", filepath.Join(l.dir, "relay-edge.internal.pem"), "-client-key", filepath.Join(l.dir, "relay-edge.internal.key"))
	}
	cmd := exec.Command(l.bin, args...)
	cmd.Env = []string{"GOMAXPROCS=2", "SSL_CERT_FILE=" + l.ca, "SSL_CERT_DIR=" + filepath.Join(l.dir, "empty")}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		l.t.Fatal(err)
	}
	l.t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if conn, err := net.DialTimeout("tcp4", addr, 100*time.Millisecond); err == nil {
			conn.Close()
			return addr
		}
		time.Sleep(10 * time.Millisecond)
	}
	l.t.Fatal("loopback gateway did not start")
	return ""
}

func TestFiveFrontAcceptance(t *testing.T) {
	if os.Getenv("SLB_ACCEPTANCE") != "1" {
		t.Skip("set SLB_ACCEPTANCE=1 for isolated process test")
	}
	l := &lab{t: t, dir: t.TempDir(), roots: x509.NewCertPool()}
	l.bin = filepath.Join(l.dir, "gateway")
	build := exec.Command("go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-o", l.bin, "../..")
	build.Env = append(os.Environ(), "CGO_ENABLED=0", "GOPROXY=off")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("gateway build: %s", out)
	}
	l.ca, _ = l.issue("root.invalid")
	raw, err := os.ReadFile(l.ca)
	if err != nil || !l.roots.AppendCertsFromPEM(raw) {
		t.Fatal("fixture trust")
	}
	l.issue("relay-edge.internal")
	l.issue("relay-origin.internal")
	cert, key := l.issue(publicHost)
	leaf, err := tls.LoadX509KeyPair(cert, key)
	if err != nil {
		t.Fatal(err)
	}
	var seen sync.Map
	var calls, canceled atomic.Int32
	payload := func(id string) string { return `{"input":"` + id + `"}` + strings.Repeat(" ", 32768) }
	app := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != publicHost {
			t.Error("wrong host")
			return
		}
		if r.URL.Path == "/health" {
			io.WriteString(w, `{"status":"ok"}`)
			return
		}
		if r.Header.Get("Authorization") != "Bearer synthetic" || r.Header.Get(admissionHeader) != "" ||
			r.Header.Get("X-Relay-Original-Size") != "" || r.Header.Get("Content-Encoding") != "" {
			t.Error("wrong application headers")
			return
		}
		if r.Header.Get("Upgrade") == "websocket" {
			wsEcho(t, w)
			return
		}
		data, err := io.ReadAll(r.Body)
		id := r.Header.Get("X-Request-ID")
		if _, duplicate := seen.LoadOrStore(id, true); duplicate || err != nil || string(data) != payload(id) {
			t.Error("duplicate or corrupt upload")
			return
		}
		calls.Add(1)
		switch id {
		case "lost":
			panic(http.ErrAbortHandler)
		case "reject":
			http.Error(w, "provider unavailable", 503)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: %s\n\n", id)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			canceled.Add(1)
		case <-time.After(25 * time.Second):
			t.Error("cancel failed to reach application")
		}
	}))
	app.TLS = &tls.Config{Certificates: []tls.Certificate{leaf}}
	app.StartTLS()
	t.Cleanup(app.Close)
	ids := []string{"47", "115", "120", "e04", "e05"}
	network := map[string]string{}
	workers := map[string]string{}
	identities := map[string]*privateMesh{}
	for i, id := range ids {
		network[id] = fmt.Sprintf("10.99.0.%d", i+1)
		workers[id] = l.start("edge", l.start("origin", app.Listener.Addr().String()))
	}
	cfg := config{Fleet: strings.Repeat("d", 64), Members: ids, Network: network}
	for _, id := range ids {
		cfg.Local = id
		_, peers, _ := configure(cfg)
		crt, k := l.issue(meshName(id))
		m, err := newMesh(cfg, peers, l.ca, crt, k)
		if err != nil {
			t.Fatal(err)
		}
		identities[id] = m
	}
	var fronts []*httptest.Server
	var pools []*pool
	var remote atomic.Int32
	var links atomic.Int32
	var firstTransport *http.Transport
	var firstRoutes map[string]string
	var firstState snapshot
	for i, id := range ids {
		cfg.Local = id
		cfg.Members = append(append([]string{}, ids[i:]...), ids[:i]...)
		p, peers, err := configure(cfg)
		if err != nil {
			t.Fatal(err)
		}
		pools = append(pools, p)
		// Replace only the physical dial. Use the production mTLS verifier,
		// byte bridge, HTTPS edge, paired mTLS origin and compression path.
		tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: l.roots, ServerName: publicHost}, ExpectContinueTimeout: time.Second,
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				var worker string
				for k, v := range peers {
					if v == addr {
						worker = k
					}
				}
				if worker == "" {
					return nil, fmt.Errorf("not a worker")
				}
				if worker == id {
					return (&net.Dialer{}).DialContext(ctx, "tcp4", workers[worker])
				}
				src, dst := identities[id], identities[worker]
				client, err := src.channel(dst.local, true)
				if err != nil {
					return nil, err
				}
				server, err := dst.channel(src.local, false)
				if err != nil {
					return nil, err
				}
				a, b := net.Pipe()
				go bridge(b, server, workers[worker])
				conn := tls.Client(a, client)
				if err := conn.HandshakeContext(ctx); err != nil {
					a.Close()
					return nil, err
				}
				remote.Add(1)
				return conn, nil
			}}
		t.Cleanup(tr.CloseIdleConnections)
		now := time.Now()
		s := snapshot{Fleet: cfg.Fleet, At: now.UnixMilli(), Nodes: map[string]sample{}}
		for _, k := range ids {
			s.Nodes[k] = sample{At: s.At, Limit: 12, Weight: 1, BudgetKbps: 3000}
		}
		if err := p.update(s, now); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			firstTransport, firstRoutes, firstState = tr, peers, s
		}
		for _, n := range p.nodes {
			if !probe(t.Context(), peers[n.id], tr) {
				t.Fatal("worker probe failed", id, n.id)
			}
			p.health(n, true, now)
		}
		front := httptest.NewUnstartedServer(p.handler(publicHost, peers, tr))
		front.EnableHTTP2 = true
		front.Config.ConnState = func(_ net.Conn, s http.ConnState) {
			if s == http.StateNew {
				links.Add(1)
			}
		}
		front.StartTLS()
		front.Client().Transport.(*http.Transport).MaxConnsPerHost = 1
		t.Cleanup(front.Close)
		fronts = append(fronts, front)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	post := func(id string, idx int) (*http.Response, error) {
		f := fronts[idx]
		req, _ := http.NewRequestWithContext(ctx, "POST", f.URL+"/v1/responses", strings.NewReader(payload(id)))
		req.Host = publicHost
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer synthetic")
		req.Header.Set("X-Request-ID", id)
		return f.Client().Do(req)
	}
	const total = 60
	results := make(chan bool, total)
	var group sync.WaitGroup
	start := time.Now()
	for i := range total {
		group.Go(func() {
			id := fmt.Sprintf("test-%d", i)
			res, err := post(id, i%len(fronts))
			if err != nil {
				results <- false
				return
			}
			defer res.Body.Close()
			r := bufio.NewReader(res.Body)
			line, _ := r.ReadString('\n')
			results <- res.StatusCode == 200 && res.ProtoMajor == 2 && line == "data: "+id+"\n"
			io.Copy(io.Discard, r)
		})
	}
	for range total {
		if !<-results {
			t.Fatal("missing or incorrect first event")
		}
	}
	if calls.Load() != total || links.Load() != 5 || remote.Load() < 20 {
		t.Fatal("unexpected call, peer or client connection count")
	}
	split := map[string]int{}
	for _, p := range pools {
		p.mu.Lock()
		for _, n := range p.nodes {
			split[n.id] += n.inflight
		}
		p.mu.Unlock()
	}
	for _, id := range ids {
		if split[id] != 12 {
			t.Fatal("unequal concurrency", split)
		}
	}
	t.Logf("all %d first events in %v, 5 HTTP/2 connections, split %v", total, time.Since(start), split)
	res, err := post("overload", 0)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 503 || calls.Load() != total {
		t.Fatal("overload escaped gates")
	}
	// After the next telemetry round, all five gateways report a full
	// gate. Their GET health probes also contend for a slot.
	updateLoad := func(active int) {
		firstState.At = max(firstState.At+1, time.Now().UnixMilli())
		for k, v := range firstState.Nodes {
			v.At, v.Active = firstState.At, active
			firstState.Nodes[k] = v
		}
		if err := pools[0].update(firstState, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	updateLoad(12)
	var checks sync.WaitGroup
	for _, n := range pools[0].nodes {
		checks.Go(func() {
			ok, busy := probeResult(ctx, firstRoutes[n.id], firstTransport)
			if ok || !busy {
				t.Error("expected gateway overload signal")
			}
			pools[0].recordProbe(n, ok, busy, time.Now())
		})
	}
	checks.Wait()
	if readyCode(pools[0]) != 200 {
		t.Fatal("overload triggered direct bypass")
	}
	res, err = post("still-full", 0)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 503 || res.Header.Get("Retry-After") != "1" || calls.Load() != total {
		t.Fatal("full pool not bounded")
	}
	cancel()
	group.Wait()
	for deadline := time.Now().Add(4 * time.Second); time.Now().Before(deadline) && canceled.Load() != total; {
		time.Sleep(10 * time.Millisecond)
	}
	if canceled.Load() != total {
		t.Fatalf("cancellations received: %d", canceled.Load())
	}
	ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
	defer stop()
	updateLoad(0)
	for _, n := range pools[0].nodes {
		ok, busy := probeResult(ctx, firstRoutes[n.id], firstTransport)
		if !ok || busy {
			t.Fatal("worker failed to recover")
		}
		pools[0].recordProbe(n, ok, busy, time.Now())
	}
	for id, want := range map[string]int{"lost": 502, "reject": 503} {
		res, err := post(id, 0)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatalf("%s: %d", id, res.StatusCode)
		}
	}
	if calls.Load() != total+2 {
		t.Fatal("replayed request")
	}
	for _, n := range pools[1].nodes {
		pools[1].health(n, n.id == "e05", time.Now())
	}
	testWS(t, fronts[1])
	t.Log("all streams canceled, overload refused, failures not replayed, bidirectional WebSocket verified")
}

func wsEcho(t *testing.T, w http.ResponseWriter) {
	c, rw, err := w.(http.Hijacker).Hijack()
	if err != nil {
		t.Error(err)
		return
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(4 * time.Second))
	rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n")
	rw.Flush()
	var frame [8]byte
	if _, err := io.ReadFull(rw, frame[:]); err != nil || frame[0] != 0x81 || frame[1] != 0x82 {
		t.Error("bad masked frame")
		return
	}
	rw.Write([]byte{0x81, 2, frame[6] ^ frame[2], frame[7] ^ frame[3]})
	rw.Flush()
	rw.ReadByte()
}

func testWS(t *testing.T, front *httptest.Server) {
	tr := front.Client().Transport.(*http.Transport).Clone()
	tr.ForceAttemptHTTP2 = false
	tr.TLSClientConfig.NextProtos = []string{"http/1.1"}
	tr.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
	defer tr.CloseIdleConnections()
	// Client.Timeout wraps the response body as read-only, even for 101.
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", front.URL+"/v1/responses", nil)
	req.Host = publicHost
	req.Header.Set("Authorization", "Bearer synthetic")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	req.Header.Set("Sec-WebSocket-Version", "13")
	res, err := tr.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	rw, ok := res.Body.(io.ReadWriteCloser)
	if !ok || res.StatusCode != 101 || res.Header.Get("Sec-WebSocket-Accept") != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("upgrade failed: %d", res.StatusCode)
	}
	if _, err := rw.Write([]byte{0x81, 0x82, 1, 2, 3, 4, 'o' ^ 1, 'k' ^ 2}); err != nil {
		t.Fatal(err)
	}
	var echo [4]byte
	if _, err := io.ReadFull(rw, echo[:]); err != nil || !bytes.Equal(echo[:], []byte{0x81, 2, 'o', 'k'}) {
		t.Fatal("wrong WebSocket reply")
	}
}
