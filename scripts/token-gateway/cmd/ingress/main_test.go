package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type capture struct {
	net.Conn
	bytes.Buffer
}

func TestSchedulerBypassOnlyBeforeClientHello(t *testing.T) {
	var r routing
	var attempts []string
	dial := func(_, addr string, _ time.Duration) (net.Conn, error) {
		attempts = append(attempts, addr)
		return nil, errors.New("unavailable")
	}
	r.connect(localEdge, dial)
	r.until.Store(time.Now().Add(time.Second).UnixNano())
	r.connect("127.0.0.1:443", dial)
	r.connect(localEdge, dial)
	r.connect(localEdge, dial)
	want := []string{localEdge, "127.0.0.1:443", localFront, localEdge, localEdge}
	if len(attempts) != len(want) {
		t.Fatal(attempts)
	}
	for i := range want {
		if attempts[i] != want[i] {
			t.Fatal(attempts)
		}
	}
}

func TestPublicFrontTrustAndImmediateWithdrawal(t *testing.T) {
	front := httptest.NewTLSServer(nil)
	defer front.Close()
	addr := front.Listener.Addr().String()
	roots := x509.NewCertPool()
	cfg := &tls.Config{RootCAs: roots, ServerName: "example.com", MinVersion: tls.VersionTLS12}
	if trustedFront(addr, cfg) {
		t.Fatal("staging leaf accepted")
	}
	roots.AddCert(front.Certificate())
	if !trustedFront(addr, cfg) {
		t.Fatal("verified HTTPS front not recognized")
	}
	cfg.ServerName = "wrong.invalid"
	if trustedFront(addr, cfg) {
		t.Fatal("invalid hostname accepted")
	}
	r := routing{permit: filepath.Join(t.TempDir(), "revoked")}
	r.until.Store(time.Now().Add(time.Hour).UnixNano())
	check := func() {
		r.connect(localEdge, func(_, addr string, _ time.Duration) (net.Conn, error) {
			if addr != localEdge {
				t.Fatal("withdrawal did not override cached readiness")
			}
			return nil, errors.New("fixture")
		})
	}
	check()
	if err := os.WriteFile(r.permit, []byte("not a permit"), 0644); err != nil {
		t.Fatal(err)
	}
	check()
}

func (c *capture) Write(data []byte) (int, error) {
	c.Buffer.Write(data)
	return c.Conn.Write(data)
}

func (c *capture) Read(b []byte) (int, error) { return c.Conn.Read(b) }

func TestExactSNI(t *testing.T) {
	for _, tc := range []struct {
		host      string
		dedicated bool
		want      string
	}{
		{production, false, "127.0.0.1:19843"}, {experiment, false, "127.0.0.1:443"},
		{production, true, "127.0.0.1:19843"}, {experiment, true, ""},
		{production + ".invalid", false, ""}, {"token-beta.72602.space", true, ""}, {"127.0.0.1", false, ""},
	} {
		a, b := net.Pipe()
		a.SetDeadline(time.Now().Add(3 * time.Second))
		c := &capture{Conn: b}
		done := make(chan error, 1)
		go func() {
			done <- tls.Client(c, &tls.Config{ServerName: tc.host, NextProtos: []string{"h2", "http/1.1"}}).Handshake()
		}()
		got, prefix := inspect(a, tc.dedicated)
		a.Close()
		err := <-done
		b.Close()
		if got != tc.want || !errors.Is(err, io.EOF) || len(prefix) == 0 || !bytes.Equal(prefix, c.Bytes()) {
			t.Fatalf("unexpected handshake routing for %s: %q %v", tc.host, got, err)
		}
	}
}

func TestHTTPRedirect(t *testing.T) {
	for _, tc := range []struct {
		host      string
		dedicated bool
		code      int
	}{{production, false, 308}, {"other.invalid", false, 421}, {production, true, 308}, {experiment, true, 421}} {
		r := httptest.NewRequest("GET", "/x%2By?q=x%2By", nil)
		r.Host = tc.host
		rec := httptest.NewRecorder()
		clearHTTP(tc.dedicated).ServeHTTP(rec, r)
		if rec.Code != tc.code || (tc.code == 308 && rec.Header().Get("Location") != "https://"+production+"/x%2By?q=x%2By") {
			t.Fatal("redirect destination or status")
		}
	}
}

func TestDirectReadinessSignal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "notify.sock")
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: path, Net: "unixgram"})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := ready(path); err != nil {
		t.Fatal(err)
	}
	conn.SetReadDeadline(time.Now().Add(time.Second))
	var b [32]byte
	n, err := conn.Read(b[:])
	if err != nil || string(b[:n]) != "READY=1" {
		t.Fatalf("unexpected readiness notification: %v", err)
	}
}
