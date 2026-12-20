package main

import (
	"io"
	"net/http"
	"net/http/httptrace"
	"sync/atomic"
)

const admissionHeader = "X-Relay-Admission"

func checkUpload(r *http.Request) bool {
	if r.Method != http.MethodPost || r.ContentLength <= 0 || r.Header.Get("Upgrade") != "" || len(r.Trailer) != 0 {
		return false
	}
	switch r.URL.Path {
	case "/v1/responses", "/v1/chat/completions", "/v1/messages":
		return true
	}
	return false
}

// The worker's 100 is hop-local. net/http handles the client's own Expect
// header when we start reading its body. Keep ResponseController flushing SSE.
type hideContinue struct{ http.ResponseWriter }

func (w hideContinue) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w hideContinue) WriteHeader(code int) {
	if code != http.StatusContinue {
		w.ResponseWriter.WriteHeader(code)
	}
}

// A transport may still be writing after RoundTrip returns. A 100 response
// or even the first attempted Read commits to this worker. If diversion wins
// the race instead, a late writer cannot consume the original stream.
type upload struct {
	src   io.Reader
	state atomic.Uint32
}

const (
	unopened = iota
	committed
	diverted
)

func (u *upload) commit() { u.state.CompareAndSwap(unopened, committed) }

func (u *upload) Read(b []byte) (int, error) {
	u.commit()
	if u.state.Load() == diverted {
		return 0, io.ErrClosedPipe
	}
	return u.src.Read(b)
}

type dispatch struct {
	pool      *pool
	node      *node
	peers     map[string]string
	transport http.RoundTripper
	check     bool
}

func (d *dispatch) RoundTrip(r *http.Request) (*http.Response, error) {
	// Count one terminal assignment, not both header exchanges. A streaming
	// response counts once its headers arrive, while its slot stays held.
	defer func() {
		d.pool.mu.Lock()
		d.node.requests++
		d.pool.mu.Unlock()
	}()
	if !d.check {
		return d.transport.RoundTrip(r)
	}
	body := &upload{src: r.Body}
	first := r.Clone(httptrace.WithClientTrace(r.Context(), &httptrace.ClientTrace{Got100Continue: body.commit}))
	first.Header.Set("Expect", "100-continue")
	first.Header.Set(admissionHeader, "check")
	first.Body = io.NopCloser(body)
	res, err := d.transport.RoundTrip(first)
	if err != nil || res.StatusCode != http.StatusServiceUnavailable || !res.Close ||
		len(res.Header.Values(admissionHeader)) != 1 || res.Header.Get(admissionHeader) != "full" || r.Context().Err() != nil ||
		!body.state.CompareAndSwap(unopened, diverted) {
		return res, err
	}
	next := d.pool.divert(d.node)
	if next == nil {
		return res, nil
	}
	res.Body.Close()
	d.node = next
	second := r.Clone(r.Context())
	second.URL.Host = d.peers[next.id]
	return d.transport.RoundTrip(second)
}
