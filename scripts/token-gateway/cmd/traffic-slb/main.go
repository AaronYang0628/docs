// Optional independent, loopback-only HTTPS ingress. This binary never
// installs routes, provisions tunnels, changes DNS or starts a gateway.
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const publicHost = "token.72602.space"

type config struct {
	Fleet   string            `json:"fleet"`
	Members []string          `json:"members"`
	Local   string            `json:"local"`
	Network map[string]string `json:"network,omitempty"`
}

func configure(c config) (*pool, map[string]string, error) {
	if !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(c.Fleet) || len(c.Members) < 2 || len(c.Members) > 10 {
		return nil, nil, errors.New("invalid inventory")
	}
	p := &pool{fleet: c.Fleet}
	peers := make(map[string]string)
	slot := regexp.MustCompile(`^e(0[4-9]|[1-9][0-9])$`)
	for _, id := range c.Members {
		port := 0
		switch {
		case id == "47":
			port = 23001
		case id == "115":
			port = 23002
		case id == "120":
			port = 23003
		case slot.MatchString(id):
			index, _ := strconv.Atoi(id[1:])
			port = 23000 + index
		default:
			return nil, nil, errors.New("not a dedicated relay slot")
		}
		if peers[id] != "" {
			return nil, nil, errors.New("duplicate member")
		}
		if id == c.Local {
			port = 19843
		}
		peers[id] = "127.0.0.1:" + strconv.Itoa(port)
		p.nodes = append(p.nodes, &node{id: id})
	}
	if c.Local != "" && peers[c.Local] == "" {
		return nil, nil, errors.New("unknown local edge")
	}
	return p, peers, nil
}

func readJSON(path string, dst any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 8193))
	if err != nil || len(data) > 8192 {
		return errors.New("invalid state size")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(new(any)) != io.EOF {
		return errors.New("invalid state")
	}
	return nil
}

func (p *pool) forward(w http.ResponseWriter, r *http.Request, host string, peers map[string]string, n *node, tr http.RoundTripper) {
	route := &dispatch{pool: p, node: n, peers: peers, transport: tr, check: checkUpload(r)}
	defer func() { p.release(route.node) }()
	proxy := httputil.ReverseProxy{
		Transport:     route,
		FlushInterval: -time.Second,
		ErrorLog:      log.New(io.Discard, "", 0),
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme, r.Out.URL.Host = "https", peers[n.id]
			r.Out.Host = host
			r.Out.GetBody = nil
			r.Out.Header.Del("X-Real-IP")
			r.Out.Header.Del("X-Relay-Original-Size")
			r.Out.Header.Del("X-Relay-Revision")
			r.Out.Header.Del("X-Relay-Limit")
			r.Out.Header.Del(admissionHeader)
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del(admissionHeader)
			if res.StatusCode == http.StatusServiceUnavailable {
				p.mu.Lock()
				route.node.backend503++
				p.mu.Unlock()
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, _ error) {
			if r.Context().Err() != nil {
				return
			}
			p.mu.Lock()
			route.node.failures++
			route.node.readyUntil = time.Time{}
			p.mu.Unlock()
			http.Error(w, "backend unavailable", http.StatusBadGateway)
		},
	}
	if route.check {
		w = hideContinue{w}
	}
	proxy.ServeHTTP(w, r)
}

func (p *pool) handler(host string, peers map[string]string, tr http.RoundTripper) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(strings.TrimSuffix(r.Host, ":443"), host) ||
			r.Method == http.MethodConnect || r.URL.IsAbs() || !strings.HasPrefix(r.URL.Path, "/") {
			http.Error(w, "invalid destination", http.StatusMisdirectedRequest)
			return
		}
		if r.ContentLength > 10<<20 {
			http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
			return
		}
		n := p.acquire(r.Context())
		if n == nil {
			if r.Context().Err() == nil {
				w.Header().Set("Retry-After", "1")
				http.Error(w, "no available relay", http.StatusServiceUnavailable)
			}
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
		p.forward(w, r, host, peers, n, tr)
	})
}

func probe(ctx context.Context, peer string, tr http.RoundTripper) bool {
	ok, _ := probeResult(ctx, peer, tr)
	return ok
}

func probeResult(ctx context.Context, peer string, tr http.RoundTripper) (ok, busy bool) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", "https://"+peer+"/health", nil)
	if err != nil {
		return false, false
	}
	req.Host = publicHost
	res, err := tr.RoundTrip(req)
	if err != nil {
		return false, false
	}
	defer res.Body.Close()
	var body struct{ Status string }
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4097))
	if err == nil && res.StatusCode == http.StatusServiceUnavailable &&
		res.Header.Get("Content-Type") == "text/plain; charset=utf-8" && bytes.Equal(raw, []byte("relay busy\n")) {
		return false, true
	}
	return err == nil && res.StatusCode == 200 && len(raw) <= 4096 &&
		json.Unmarshal(raw, &body) == nil && body.Status == "ok", false
}

func (p *pool) metrics(w http.ResponseWriter, _ *http.Request) {
	var text strings.Builder
	p.mu.Lock()
	fmt.Fprintf(&text, "slb_waiting %d\nslb_queued_total %d\nslb_rejected_total %d\n", p.waiting, p.queued, p.rejected)
	now := time.Now()
	for _, n := range p.nodes {
		healthy := 0
		if n.Weight > 0 && fresh(p.at, now) && fresh(n.At, now) && now.Before(n.readyUntil) {
			healthy = 1
		}
		fmt.Fprintf(&text, "slb_ready{node=%q} %d\nslb_inflight{node=%q} %d\nslb_requests_total{node=%q} %d\n",
			n.id, healthy, n.id, n.inflight, n.id, n.requests)
		fmt.Fprintf(&text, "slb_backend_503_total{node=%q} %d\nslb_transport_failures_total{node=%q} %d\n",
			n.id, n.backend503, n.id, n.failures)
		fmt.Fprintf(&text, "slb_diverted_total{node=%q} %d\n", n.id, n.diverted)
	}
	p.mu.Unlock()
	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	io.WriteString(w, text.String())
}

// The outer SNI router can bypass a failed scheduler before accepting a
// new TLS connection. Capacity exhaustion is not a routing failure.
func (p *pool) readiness(w http.ResponseWriter, _ *http.Request) {
	p.mu.Lock()
	now := time.Now()
	ok := false
	for _, n := range p.nodes {
		if fresh(p.at, now) && fresh(n.At, now) && n.Weight > 0 &&
			(now.Before(n.readyUntil) || now.Before(n.fullUntil)) {
			ok = true
			break
		}
	}
	p.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	if !ok {
		http.Error(w, "bypass", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func periodically(ctx context.Context, every time.Duration, run func()) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		run()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func main() {
	routes := flag.String("routes", "", "pinned local membership JSON")
	state := flag.String("state", "", "read-only numeric state JSON")
	cert := flag.String("cert", "", "front certificate chain")
	key := flag.String("key", "", "front certificate key")
	meshCA := flag.String("mesh-ca", "", "dedicated private peer CA")
	meshCert := flag.String("mesh-cert", "", "private node identity")
	meshKey := flag.String("mesh-key", "", "private node key")
	demo := flag.Bool("simulate", false, "run offline skew simulation without files or network")
	check := flag.Bool("check", false, "validate a routes/state pair offline without opening listeners")
	flag.Parse()
	if *demo {
		simulate(os.Stdout)
		return
	}
	var c config
	if *state == "" || readJSON(*routes, &c) != nil {
		log.Fatal("missing dedicated SLB configuration")
	}
	p, peers, err := configure(c)
	if err != nil {
		log.Fatal("invalid local membership")
	}
	var mesh *privateMesh
	if c.Network != nil {
		mesh, err = newMesh(c, peers, *meshCA, *meshCert, *meshKey)
		if err != nil {
			log.Fatal("invalid private peer configuration")
		}
	}
	refresh := func() bool {
		var s snapshot
		return readJSON(*state, &s) == nil && p.update(s, time.Now()) == nil
	}
	if !refresh() {
		log.Fatal("missing or stale initial state")
	}
	if *check {
		fmt.Printf("SLB configuration valid: %d members; no probes or listeners\n", len(p.nodes))
		return
	}
	if *cert == "" || *key == "" {
		log.Fatal("missing dedicated SLB certificate")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	tr := &http.Transport{
		TLSClientConfig:    &tls.Config{MinVersion: tls.VersionTLS12, ServerName: publicHost},
		DisableCompression: true, TLSHandshakeTimeout: 5 * time.Second, IdleConnTimeout: 60 * time.Second,
		MaxIdleConnsPerHost: 24, ResponseHeaderTimeout: 600 * time.Second, ExpectContinueTimeout: time.Second,
	}
	if mesh != nil {
		if err := mesh.start(ctx); err != nil {
			log.Fatal("private mesh listener unavailable")
		}
		tr.DialContext = mesh.dial
	}
	go periodically(ctx, time.Second, func() { refresh() })
	for _, n := range p.nodes {
		go periodically(ctx, 10*time.Second, func() {
			p.mu.Lock()
			enabled := n.Weight > 0 && fresh(n.At, time.Now()) && fresh(p.at, time.Now())
			p.mu.Unlock()
			var ok, busy bool
			if enabled {
				ok, busy = probeResult(ctx, peers[n.id], tr)
			}
			p.recordProbe(n, ok, busy, time.Now())
		})
	}
	local := http.NewServeMux()
	local.HandleFunc("GET /metrics", p.metrics)
	local.HandleFunc("GET /ready", p.readiness)
	metrics := http.Server{Addr: "127.0.0.1:23444", Handler: local, ReadHeaderTimeout: 5 * time.Second}
	server := http.Server{Addr: "127.0.0.1:23443", Handler: p.handler(publicHost, peers, tr),
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 600 * time.Second, IdleTimeout: 75 * time.Second,
		MaxHeaderBytes: 64 << 10, ErrorLog: log.New(io.Discard, "", 0),
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, GetConfigForClient: func(hello *tls.ClientHelloInfo) (*tls.Config, error) {
			if !strings.EqualFold(hello.ServerName, publicHost) {
				return nil, errors.New("unexpected SNI")
			}
			return nil, nil
		}},
	}
	go func() {
		if err := metrics.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal("SLB metrics unavailable")
		}
	}()
	go func() {
		if err := server.ListenAndServeTLS(*cert, *key); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal("SLB listener unavailable")
		}
	}()
	<-ctx.Done()
	drain, done := context.WithTimeout(context.Background(), 600*time.Second)
	defer done()
	_ = server.Shutdown(drain)
	_ = metrics.Shutdown(drain)
}
