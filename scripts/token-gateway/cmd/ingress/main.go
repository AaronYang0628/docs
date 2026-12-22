// Token entry SNI router. No private keys or client TLS termination here.
// All destinations are fixed loopback listeners; unmatched names are closed.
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
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	production  = "token.72602.space"
	experiment  = "token-test.72602.space"
	maxHello    = 64 << 10
	localEdge   = "127.0.0.1:19843"
	localFront  = "127.0.0.1:23443"
	frontPermit = "/etc/traffic-slb/public-enabled"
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
				target = localEdge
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

// Only new connections use the readiness decision. The default route and
// the experiment never depend on an SLB response or on cloud DNS.
type routing struct {
	until  atomic.Int64
	permit string
}

// An operator can revoke new handoffs without stopping long-lived streams.
// Require a root-owned, non-writable marker in the protected config directory.
func permitted(path string) bool {
	fi, err := os.Lstat(path)
	if err != nil || !fi.Mode().IsRegular() || fi.Mode().Perm() != 0644 || fi.Size() != 0 {
		return false
	}
	stat, ok := fi.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == 0
}

// Readiness alone cannot distinguish an isolated self-signed front from a
// public endpoint. Use a separate TLS handshake; never replay a ClientHello.
func trustedFront(addr string, cfg *tls.Config) bool {
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: time.Second}, "tcp4", addr, cfg)
	if err != nil {
		return false
	}
	defer conn.Close()
	state := conn.ConnectionState()
	return len(state.VerifiedChains) != 0 && time.Until(state.PeerCertificates[0].NotAfter) > 24*time.Hour
}

func (r *routing) watch() {
	client := &http.Client{
		Timeout:       time.Second,
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	for {
		until := int64(0)
		if permitted(r.permit) {
			if res, err := client.Get("http://127.0.0.1:23444/ready"); err == nil {
				res.Body.Close()
				if res.StatusCode == http.StatusOK && trustedFront(localFront, &tls.Config{
					ServerName: production, MinVersion: tls.VersionTLS12,
				}) {
					until = time.Now().Add(4 * time.Second).UnixNano()
				}
			}
		}
		r.until.Store(until)
		time.Sleep(2 * time.Second)
	}
}

func (r *routing) connect(target string, dial func(string, string, time.Duration) (net.Conn, error)) (net.Conn, error) {
	if target == localEdge && time.Now().UnixNano() < r.until.Load() && (r.permit == "" || permitted(r.permit)) {
		conn, err := dial("tcp4", localFront, 300*time.Millisecond)
		if err == nil {
			return conn, nil
		}
		r.until.Store(0)
	}
	return dial("tcp4", target, 2*time.Second)
}

// Linux TCP_USER_TIMEOUT bounds unacknowledged or zero-window writes.
// A stream waiting for its next SSE event has no pending bytes to time out.
func boundStalledWrites(c *net.TCPConn, limit time.Duration) error {
	if runtime.GOOS != "linux" {
		return nil
	}
	const tcpUserTimeout = 18 // linux/tcp.h, milliseconds
	raw, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		sockErr = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_TCP, tcpUserTimeout, int(limit.Milliseconds()))
	}); err != nil {
		return err
	}
	return sockErr
}

func (r *routing) forward(client net.Conn, dedicated bool) {
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(7 * time.Second))
	target, prefix := inspect(client, dedicated)
	if target == "" {
		return
	}
	if tcp, ok := client.(*net.TCPConn); ok && dedicated && r.permit != "" {
		// Don't turn a missing kernel option into a public outage.
		_ = boundStalledWrites(tcp, 5*time.Minute)
	}
	up, err := r.connect(target, net.DialTimeout)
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
	slb := flag.Bool("slb", false, "prefer a healthy local scheduler for production SNI only")
	flag.Parse()
	var route routing
	if *slb {
		if !*dedicated && !*direct {
			log.Fatal("SLB not permitted on the verification listener")
		}
		route.permit = frontPermit
		go route.watch()
	}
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
				route.forward(c, *dedicated)
			}()
		default:
			_ = c.Close()
		}
	}
}
