package main

import (
	"errors"
	"net"
	"syscall"
	"testing"
	"time"
)

func TestStallTimeoutPreservesIdleAndReleasesBlockedWriter(t *testing.T) {
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	src, err := net.DialTCP("tcp4", nil, ln.Addr().(*net.TCPAddr))
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close()
	dst, err := ln.AcceptTCP()
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close()
	if err := src.SetReadBuffer(4096); err != nil {
		t.Fatal(err)
	}
	if err := dst.SetWriteBuffer(32768); err != nil {
		t.Fatal(err)
	}
	if err := boundStalledWrites(dst, 750*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	dst.SetWriteDeadline(time.Now().Add(10 * time.Second))
	src.SetReadDeadline(time.Now().Add(3 * time.Second))
	time.Sleep(time.Second) // longer than the user timeout, with no outstanding data
	if _, err := dst.Write([]byte("a")); err != nil {
		t.Fatal(err)
	}
	var b [1]byte
	if _, err := src.Read(b[:]); err != nil || b[0] != 'a' {
		t.Fatal("idle stream lost")
	}
	// Stop reading entirely. The kernel, not the write deadline, must release this connection.
	_, err = dst.Write(make([]byte, 4<<20))
	if !errors.Is(err, syscall.ETIMEDOUT) {
		t.Fatalf("unexpected stalled write result: %v", err)
	}
}
