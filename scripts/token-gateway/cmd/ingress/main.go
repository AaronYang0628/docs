// Token entry SNI router. No certificates or decryption here.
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

func inspect(conn net.Conn, dedicated bool) (string, []byte) {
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
				if !dedicated {
					target = "127.0.0.1:443"
				}
			}
			return nil, errors.New("inspection complete")
		},
	})
	_ = peek.Handshake()
	return target, prefix.Bytes()
}

func forward(client net.Conn, dedicated bool) {
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(7 * time.Second))
	target, prefix := inspect(client, dedicated)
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

func clearHTTP(dedicated bool) http.Handler {
	test := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.Host = experiment
			p.Out.URL.Scheme, p.Out.URL.Host = "http", "127.0.0.1:80"
		},
		ErrorLog:  log.New(io.Discard, "", 0),
		Transport: &http.Transport{DisableCompression: true, ResponseHeaderTimeout: 8 * time.Second},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect || r.URL.IsAbs() || !strings.HasPrefix(r.URL.RequestURI(), "/") {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		switch strings.ToLower(strings.TrimSuffix(r.Host, ":80")) {
		case production:
			w.Header().Set("Location", "https://"+production+r.URL.RequestURI())
			w.WriteHeader(http.StatusPermanentRedirect)
		case experiment:
			if dedicated {
				http.Error(w, "unknown host", http.StatusMisdirectedRequest)
			} else {
				test.ServeHTTP(w, r)
			}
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

// Direct testing requires an explicit mode and the systemd readiness socket.
// The separate firewall guard must exist before either listener is bound.
func ready(socket string) error {
	c, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: socket, Net: "unixgram"})
	if err != nil {
		return err
	}
	defer c.Close()
	_, err = c.Write([]byte("READY=1"))
	return err
}

func main() {
	source := flag.String("allow-file", "", "one candidate verification IPv4")
	direct := flag.Bool("direct-test", false, "accept direct host overrides via the guarded listeners")
	dedicated := flag.Bool("dedicated", false, "serve only the token domain on a dedicated IPv4 host")
	flag.Parse()
	var allowed netip.Addr
	httpsPort, httpPort := "19846", "19847"
	if *dedicated {
		if *source != "" || *direct || os.Getenv("NOTIFY_SOCKET") == "" {
			log.Fatal("dedicated entry requires an independent service unit")
		}
		httpsPort, httpPort = "443", "80"
	} else if *direct {
		if *source != "" || os.Getenv("NOTIFY_SOCKET") == "" {
			log.Fatal("direct testing needs its own service unit")
		}
		httpsPort, httpPort = "19848", "19849"
	} else {
		b, err := os.ReadFile(*source)
		addr, parseErr := netip.ParseAddr(strings.TrimSpace(string(b)))
		if err != nil || parseErr != nil || !addr.Is4() || !addr.IsGlobalUnicast() {
			log.Fatal("verification source is not configured")
		}
		allowed = addr
	}
	bind := func(port string) net.Listener {
		l, err := net.Listen("tcp4", "0.0.0.0:"+port)
		if err != nil {
			log.Fatal("candidate listener unavailable")
		}
		if *direct || *dedicated {
			return l
		}
		return sourceListener{l, allowed}
	}
	https := bind(httpsPort)
	httpIn := bind(httpPort)
	web := &http.Server{Handler: clearHTTP(*dedicated), ReadHeaderTimeout: 7 * time.Second,
		ReadTimeout: 20 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 30 * time.Second,
		ErrorLog: log.New(io.Discard, "", 0)}
	go func() {
		if web.Serve(httpIn) != nil {
			log.Fatal("candidate HTTP listener stopped")
		}
	}()
	if *direct || *dedicated {
		if err := ready(os.Getenv("NOTIFY_SOCKET")); err != nil {
			log.Fatal("could not confirm listener readiness")
		}
	}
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
				forward(c, *dedicated)
			}()
		default:
			_ = c.Close()
		}
	}
}
