package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"
)

const (
	minLimit    = 8
	maxLimit    = 24
	maxWaiting  = 32
	controlHost = "relay-origin.internal"
	syncPath    = "/limit"
)

type setting struct {
	Limit    int   `json:"limit"`
	Revision int64 `json:"revision"`
}

func (s setting) valid() bool {
	return s.Limit >= minLimit && s.Limit <= maxLimit && s.Revision > 0 && s.Revision < 1<<53
}

type limitStatus struct {
	setting
	Active int  `json:"active"`
	Peak   int  `json:"peak"`
	Synced bool `json:"synced"`
}

// A reduction affects admission only. Requests hold their place until the
// proxy (including any SSE or upgraded stream) finishes.
type admission struct {
	mu      sync.Mutex
	current setting
	active  int
	waiting int
	wake    chan struct{}
	last    [maxLimit + 1]time.Time
	ack     time.Time
	path    string
}

func (a *admission) config() setting {
	if a.current.Limit == 0 {
		return setting{Limit: 12, Revision: 1}
	}
	return a.current
}

func (a *admission) enter() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.active >= a.config().Limit {
		return false
	}
	a.active++
	return true
}

// Browsers multiplex short requests in bursts. Bound waiting independently
// from work in flight. Never buffer an upload or wait on a WebSocket upgrade.
func (a *admission) admit(r *http.Request) bool {
	if a.enter() {
		return true
	}
	if (r.Method != "GET" && r.Method != "HEAD") || r.ContentLength != 0 || r.Header.Get("Upgrade") != "" {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.waiting >= maxWaiting {
		return false
	}
	a.waiting++
	defer func() { a.waiting-- }()
	ctx, cancel := context.WithTimeout(r.Context(), 500*time.Millisecond)
	defer cancel()
	for ctx.Err() == nil {
		if a.active < a.config().Limit {
			a.active++
			return true
		}
		if a.wake == nil {
			a.wake = make(chan struct{})
		}
		ready := a.wake
		a.mu.Unlock()
		select {
		case <-ready:
		case <-ctx.Done():
		}
		a.mu.Lock()
	}
	return false
}

func (a *admission) notify() {
	if a.wake != nil && a.active < a.config().Limit {
		close(a.wake)
		a.wake = nil
	}
}

func (a *admission) leave() {
	a.mu.Lock()
	defer a.mu.Unlock()
	// Record each level just before dropping below it, even if a burst
	// begins and ends between two ten-second samples.
	a.last[a.active] = time.Now()
	a.active--
	a.notify()
}

func (a *admission) snapshot() limitStatus {
	a.mu.Lock()
	defer a.mu.Unlock()
	peak := maxLimit
	for peak > a.active && time.Since(a.last[peak]) > time.Hour {
		peak--
	}
	return limitStatus{a.config(), a.active, peak, time.Since(a.ack) < 10*time.Second}
}

// Only the private mTLS listener accepts this host. Public requests always
// carry the fixed public Host across the link. This route cannot change limits.
func (a *admission) serveSync(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" || r.RequestURI != syncPath || r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	a.mu.Lock()
	s := a.config()
	if r.Header.Get("X-Relay-Revision") == strconv.FormatInt(s.Revision, 10) &&
		r.Header.Get("X-Relay-Limit") == strconv.Itoa(s.Limit) {
		a.ack = time.Now()
	}
	a.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(s)
}

func (a *admission) syncOnce(link http.RoundTripper) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://"+controlHost+syncPath, nil)
	a.mu.Lock()
	old := a.current
	a.mu.Unlock()
	req.Header.Set("X-Relay-Revision", strconv.FormatInt(old.Revision, 10))
	req.Header.Set("X-Relay-Limit", strconv.Itoa(old.Limit))
	res, err := link.RoundTrip(req)
	if err != nil {
		return
	}
	defer res.Body.Close()
	var next setting
	raw, err := io.ReadAll(io.LimitReader(res.Body, 257))
	if res.StatusCode != 200 || err != nil || len(raw) > 256 || json.Unmarshal(raw, &next) != nil || !next.valid() {
		return
	}
	a.mu.Lock()
	a.current = next
	a.notify()
	a.mu.Unlock()
}

func (a *admission) follow(link http.RoundTripper) {
	for {
		a.syncOnce(link)
		time.Sleep(2 * time.Second)
	}
}

// The origin is the sole writer. Commit to the service's private state
// directory before publishing a revision to either gateway.
func (a *admission) change(next int, expected int64) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	prev := a.config()
	s := setting{next, prev.Revision + 1}
	if !s.valid() {
		return 400
	}
	if prev.Revision != expected || time.Since(a.ack) >= 10*time.Second {
		return 409
	}
	if next == prev.Limit {
		return 200
	}
	f, err := os.CreateTemp(filepath.Dir(a.path), ".limit-")
	if err != nil {
		return 503
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(s)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil || os.Rename(f.Name(), a.path) != nil {
		return 503
	}
	a.current = s
	a.notify()
	a.ack = time.Time{}
	log.Printf("concurrency: operator=kuma-admin old=%d new=%d revision=%d", prev.Limit, s.Limit, s.Revision)
	return 202
}

func (a *admission) serveLocal(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if r.RequestURI != syncPath {
		w.WriteHeader(404)
		return
	}
	switch r.Method {
	case "GET":
	case "POST":
		var v struct {
			Limit    int   `json:"limit"`
			Revision int64 `json:"revision"`
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128))
		d.DisallowUnknownFields()
		if r.Header.Get("Content-Type") != "application/json" || d.Decode(&v) != nil || d.Decode(new(any)) != io.EOF {
			w.WriteHeader(400)
			return
		}
		w.WriteHeader(a.change(v.Limit, v.Revision))
	default:
		w.WriteHeader(405)
		return
	}
	json.NewEncoder(w).Encode(a.snapshot())
}

// Dedicated gateways have a stable slot, independent of their current IP or
// position in the registry. Reserve the first three slots for existing paths.
func fleetSlot(instance string) (int, bool) {
	if len(instance) != 3 || instance[0] != 'e' || instance[1] < '0' || instance[1] > '9' ||
		instance[2] < '0' || instance[2] > '9' {
		return 0, false
	}
	n, err := strconv.Atoi(instance[1:])
	return n, err == nil && n >= 4
}

// Keep each origin's persisted limit and operator socket paired. The old
// deployment has no instance variable and keeps its existing paths.
func controlSocket(instance, stateDir string) (string, error) {
	if _, ok := fleetSlot(instance); ok && stateDir == "/var/lib/token-"+instance+"-limit" {
		return "/run/token-secondary-control/limit-" + instance + ".sock", nil
	}
	switch {
	case instance == "" && stateDir == "/var/lib/token-secondary-limit":
		return "/run/token-secondary-control/limit.sock", nil
	case instance == "wrq" && stateDir == "/var/lib/token-wrq-limit":
		return "/run/token-secondary-control/limit-wrq.sock", nil
	case instance == "p47" && stateDir == "/var/lib/token-p47-limit":
		return "/run/token-secondary-control/limit-p47.sock", nil
	default:
		return "", errors.New("unexpected control instance or state directory")
	}
}

func (a *admission) startControl() error {
	socketPath, err := controlSocket(os.Getenv("TOKEN_LIMIT_INSTANCE"), os.Getenv("STATE_DIRECTORY"))
	if err != nil {
		return err
	}
	if os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) || os.Getenv("LISTEN_FDS") != "1" {
		return errors.New("expected systemd state and socket")
	}
	a.path = filepath.Join(os.Getenv("STATE_DIRECTORY"), "limit.json")
	raw, err := os.ReadFile(a.path)
	if !errors.Is(err, os.ErrNotExist) {
		if err != nil || json.Unmarshal(raw, &a.current) != nil || !a.current.valid() {
			return errors.New("invalid persisted limit")
		}
	}
	f := os.NewFile(3, "limit.sock")
	defer f.Close()
	l, err := net.FileListener(f)
	if err != nil || l.Addr().Network() != "unix" || l.Addr().String() != socketPath {
		return errors.New("invalid listener")
	}
	srv := http.Server{
		ReadTimeout: 3 * time.Second, WriteTimeout: 4 * time.Second, IdleTimeout: 4 * time.Second,
		MaxHeaderBytes: 4096, Handler: http.HandlerFunc(a.serveLocal),
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			allowed := false
			if raw, err := c.(*net.UnixConn).SyscallConn(); err == nil {
				raw.Control(func(fd uintptr) {
					cred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
					allowed = err == nil && cred.Uid == 65532
				})
			}
			if !allowed {
				c.Close()
			}
			return ctx
		},
	}
	go func() {
		if srv.Serve(l) != nil {
			log.Print("limit listener stopped")
		}
	}()
	return nil
}
