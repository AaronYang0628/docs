package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

type capture struct {
	net.Conn
	bytes.Buffer
}

func (c *capture) Write(data []byte) (int, error) {
	c.Buffer.Write(data)
	return c.Conn.Write(data)
}

func (c *capture) Read(b []byte) (int, error) { return c.Conn.Read(b) }

func TestExactSNI(t *testing.T) {
	for host, want := range map[string]string{
		production: "127.0.0.1:19843", experiment: "127.0.0.1:443",
		production + ".invalid": "", "token-beta.72602.space": "", "127.0.0.1": "",
	} {
		a, b := net.Pipe()
		a.SetDeadline(time.Now().Add(3 * time.Second))
		c := &capture{Conn: b}
		done := make(chan error, 1)
		go func() {
			done <- tls.Client(c, &tls.Config{ServerName: host, NextProtos: []string{"h2", "http/1.1"}}).Handshake()
		}()
		got, prefix := inspect(a)
		a.Close()
		err := <-done
		b.Close()
		if got != want || !errors.Is(err, io.EOF) || len(prefix) == 0 || !bytes.Equal(prefix, c.Bytes()) {
			t.Fatalf("unexpected handshake routing for %s: %q %v", host, got, err)
		}
	}
}

func TestHTTPRedirect(t *testing.T) {
	h := clearHTTP()
	for _, tc := range []struct {
		host string
		code int
	}{{production, 308}, {"other.invalid", 421}} {
		r := httptest.NewRequest("GET", "/x%2By?q=x%2By", nil)
		r.Host = tc.host
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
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
