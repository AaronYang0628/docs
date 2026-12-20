// Candidate-only SNI demultiplexer. No certificates or decryption here.
// Both destinations are fixed loopback listeners; unmatched names are closed.
package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"os"
	"strings"
	"time"
)

const (
	production = "token.72602.space"
	experiment = "token-test.72602.space"
	maxHello   = 64 << 10
)

// Parse a bounded ClientHello with the standard TLS stack. No response bytes
// (including the deliberate handshake failure) reach the original connection.
type peekConn struct {
	net.Conn
	reader io.Reader
}

func (p peekConn) Read(b []byte) (int, error)  { return p.reader.Read(b) }
func (p peekConn) Write(b []byte) (int, error) { return len(b), nil }

func inspect(conn net.Conn) (string, []byte) {
	var prefix bytes.Buffer
	var target string
	stream := io.TeeReader(io.LimitReader(conn, maxHello), &prefix)
	peek := tls.Server(peekConn{conn, stream}, &tls.Config{
		MinVersion: tls.VersionTLS12,
		GetConfigForClient: func(info *tls.ClientHelloInfo) (*tls.Config, error) {
			switch strings.ToLower(info.ServerName) {
			case production:
				target = "127.0.0.1:19843"
			case experiment:
				target = "127.0.0.1:443"
			}
			return nil, errors.New("inspection complete")
		},
	})
	_ = peek.Handshake()
	return target, prefix.Bytes()
}

func forward(client net.Conn) {
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(7 * time.Second))
	target, prefix := inspect(client)
	if target == "" {
		return
	}
	up, err := net.DialTimeout("tcp4", target, 2*time.Second)
	if err != nil {
		return
	}
	defer up.Close()
	_ = up.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := up.Write(prefix); err != nil {
		return
	}
	_ = up.SetWriteDeadline(time.Time{})
	_ = client.SetDeadline(time.Time{})
	go func() {
		_, _ = io.Copy(up, client)
		_ = up.Close()
	}()
	_, _ = io.Copy(client, up)
}

func clearHTTP() http.Handler {
	test := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.Host = experiment
			p.Out.URL.Scheme, p.Out.URL.Host = "http", "127.0.0.1:80"
		},
		ErrorLog:  log.New(io.Discard, "", 0),
		Transport: &http.Transport{DisableCompression: true, ResponseHeaderTimeout: 8 * time.Second},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch strings.ToLower(strings.TrimSuffix(r.Host, ":80")) {
		case production:
			w.Header().Set("Location", "https://"+production+r.URL.RequestURI())
			w.WriteHeader(http.StatusPermanentRedirect)
		case experiment:
			test.ServeHTTP(w, r)
		default:
			http.Error(w, "unknown host", http.StatusMisdirectedRequest)
		}
	})
}

type sourceListener struct {
	net.Listener
	allowed netip.Addr
}

func (l sourceListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if c.RemoteAddr().(*net.TCPAddr).AddrPort().Addr().Unmap() == l.allowed {
			return c, nil
		}
		_ = c.Close()
	}
}

func main() {
	source := flag.String("allow-file", "", "one candidate verification IPv4")
	flag.Parse()
	b, err := os.ReadFile(*source)
	allowed, parseErr := netip.ParseAddr(strings.TrimSpace(string(b)))
	if err != nil || parseErr != nil || !allowed.Is4() || !allowed.IsGlobalUnicast() {
		log.Fatal("verification source is not configured")
	}
	bind := func(port string) net.Listener {
		l, err := net.Listen("tcp4", "0.0.0.0:"+port)
		if err != nil {
			log.Fatal("candidate listener unavailable")
		}
		return sourceListener{l, allowed}
	}
	https := bind("19846")
	httpIn := bind("19847")
	web := &http.Server{Handler: clearHTTP(), ReadHeaderTimeout: 7 * time.Second,
		ReadTimeout: 20 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 30 * time.Second,
		ErrorLog: log.New(io.Discard, "", 0)}
	go func() {
		if web.Serve(httpIn) != nil {
			log.Fatal("candidate HTTP listener stopped")
		}
	}()
	slots := make(chan struct{}, 100)
	for {
		c, err := https.Accept()
		if err != nil {
			log.Fatal("candidate TLS listener stopped")
		}
		select {
		case slots <- struct{}{}:
			go func() {
				defer func() { <-slots }()
				forward(c)
			}()
		default:
			_ = c.Close()
		}
	}
}
