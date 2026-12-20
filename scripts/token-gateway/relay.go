// A paired request-body codec. A client cannot select the peer, destination,
// link mode or private framing headers. No credentials are configured here.
package main

import (
	"bytes"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/klauspost/compress/zstd"
)

const (
	threshold       = 32 << 10
	maxBody         = 10 << 20
	framing         = "X-Relay-Original-Size"
	admissionHeader = "X-Relay-Admission"
)

type counters struct {
	gate     admission
	requests atomic.Uint64
	failures atomic.Uint64
	rejected atomic.Uint64
	upstream atomic.Uint64
	invalid  atomic.Uint64
	encoded  atomic.Uint64
	plain    atomic.Uint64
	wire     atomic.Uint64
}

func eligible(r *http.Request) bool {
	if r.Method != http.MethodPost || r.ContentLength < threshold || r.ContentLength > maxBody ||
		len(r.Header.Values("Content-Encoding")) != 0 || r.Header.Get("Upgrade") != "" ||
		len(r.Trailer) != 0 {
		return false
	}
	switch r.URL.Path {
	case "/v1/chat/completions", "/v1/responses", "/v1/messages":
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		return err == nil && media == "application/json"
	}
	return false
}

type countWriter struct {
	io.Writer
	n uint64
}

func (w *countWriter) Write(b []byte) (int, error) {
	n, err := w.Writer.Write(b)
	w.n += uint64(n)
	return n, err
}

func encode(body io.ReadCloser, size int64, stats *counters) io.ReadCloser {
	reader, writer := io.Pipe()
	go func() {
		defer body.Close()
		dst := &countWriter{Writer: writer}
		z, err := zstd.NewWriter(dst, zstd.WithEncoderLevel(zstd.EncoderLevelFromZstd(3)),
			zstd.WithEncoderConcurrency(1), zstd.WithWindowSize(1<<20))
		if err != nil {
			writer.CloseWithError(err)
			return
		}
		buf := make([]byte, 64<<10)
		for remaining := size; remaining > 0 && err == nil; {
			n := min(int64(len(buf)), remaining)
			_, err = io.ReadFull(body, buf[:n])
			if err == nil {
				_, err = z.Write(buf[:n])
			}
			remaining -= n
			if err == nil && remaining > 0 {
				err = z.Flush()
			}
		}
		if err == nil {
			err = z.Close()
		}
		if err == nil {
			stats.encoded.Add(1)
			stats.plain.Add(uint64(size))
			stats.wire.Add(dst.n)
		}
		writer.CloseWithError(err)
	}()
	return reader
}

// Verify the complete frame, declared size and decompressed limit before any
// bytes of a compressed request are released to the destination.
func decode(r *http.Request) error {
	sizes := r.Header.Values(framing)
	size, err := strconv.ParseInt(r.Header.Get(framing), 10, 64)
	if err != nil || len(sizes) != 1 || size < threshold || size > maxBody ||
		len(r.Header.Values("Content-Encoding")) != 1 || r.Header.Get("Content-Encoding") != "zstd" {
		return errors.New("bad envelope")
	}
	defer r.Body.Close()
	src := &io.LimitedReader{R: r.Body, N: maxBody + (1 << 20)}
	z, err := zstd.NewReader(src, zstd.WithDecoderConcurrency(1),
		zstd.WithDecoderMaxMemory(4<<20), zstd.WithDecoderMaxWindow(1<<20))
	if err != nil {
		return err
	}
	defer z.Close()
	data := make([]byte, size)
	if _, err := io.ReadFull(z, data); err != nil {
		return errors.New("incomplete frame")
	}
	// Read through the trailing checksum, including when the final block
	// ends on the exact declared length. Reject a larger decoded stream.
	var extra [1]byte
	if n, err := io.ReadFull(z, extra[:]); n != 0 || err != io.EOF || src.N == 0 {
		return errors.New("incomplete or oversized frame")
	}
	r.Header.Del(framing)
	r.Header.Del("Content-Encoding")
	r.Header.Del("Content-Length")
	r.ContentLength = size
	r.TransferEncoding = nil
	r.Body = io.NopCloser(bytes.NewReader(data))
	if !eligible(r) {
		return errors.New("unexpected framed request")
	}
	return nil
}

func relay(host, peer string, edge bool, transport http.RoundTripper, stats *counters) http.Handler {
	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -time.Second,
		ErrorLog:      log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, _ error) {
			stats.failures.Add(1)
			http.Error(w, "relay unavailable", http.StatusBadGateway)
		},
		ModifyResponse: func(res *http.Response) error {
			// Only this edge's gate can decline an unopened upload. Never
			// let an application or origin response authorize another choice.
			res.Header.Del(admissionHeader)
			// Count only responses from the real upstream, not the origin's
			// own 502/503 or a second copy of the same response on the edge.
			if !edge && res.StatusCode >= 500 && res.StatusCode < 600 {
				stats.upstream.Add(1)
			}
			return nil
		},
		Rewrite: func(p *httputil.ProxyRequest) {
			out := p.Out
			out.URL.Scheme, out.URL.Host = "https", peer
			out.Host = host
			out.GetBody = nil
			out.Header.Del("X-Real-IP")
			out.Header.Del(framing)
			out.Header.Del(admissionHeader)
			p.SetXForwarded()
			if edge && eligible(out) && eligible(p.In) {
				out.Header.Set(framing, strconv.FormatInt(out.ContentLength, 10))
				out.Header.Set("Content-Encoding", "zstd")
				out.Header.Del("Content-Length")
				out.Body = encode(out.Body, out.ContentLength, stats)
				out.ContentLength = -1
			}
			if !edge {
				// The origin accepts only its mTLS edge client. Never append
				// an untrusted client-supplied forwarding chain.
				if ip := net.ParseIP(p.In.Header.Get("X-Forwarded-For")); ip != nil {
					out.Header.Set("X-Forwarded-For", ip.String())
				}
			}
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !edge && r.Host == controlHost {
			stats.gate.serveSync(w, r)
			return
		}
		if !strings.EqualFold(strings.TrimSuffix(r.Host, ":443"), host) ||
			r.Method == http.MethodConnect || r.URL.IsAbs() {
			http.Error(w, "invalid destination", http.StatusMisdirectedRequest)
			return
		}
		if r.ContentLength > maxBody {
			http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
			return
		}
		check := edge && r.Method == http.MethodPost && r.ContentLength > 0 &&
			r.Header.Get(admissionHeader) == "check" && r.Header.Get("Expect") == "100-continue"
		if !stats.gate.admit(r) {
			if r.Context().Err() != nil {
				return
			}
			stats.rejected.Add(1)
			if check {
				// Close the HTTP/1.1 hop so the sender need not upload a body
				// just to make the connection reusable.
				w.Header().Set(admissionHeader, "full")
				w.Header().Set("Connection", "close")
			}
			http.Error(w, "relay busy", http.StatusServiceUnavailable)
			return
		}
		defer stats.gate.leave()
		stats.requests.Add(1)
		if check {
			r.Header.Del("Expect")
			w.WriteHeader(http.StatusContinue)
		}
		if !edge && len(r.Header.Values(framing)) > 0 {
			if err := decode(r); err != nil {
				stats.invalid.Add(1)
				http.Error(w, "invalid upload", http.StatusBadRequest)
				return
			}
		} else {
			r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		}
		proxy.ServeHTTP(w, r)
	})
}
