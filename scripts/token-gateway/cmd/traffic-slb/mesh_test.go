package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMeshAuthenticatesBothAddressesBeforeForwarding(t *testing.T) {
	dir := t.TempDir()
	save := func(file, kind string, data []byte) string {
		path := filepath.Join(dir, file)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: data}), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	now := time.Now()
	rootPub, rootKey, _ := ed25519.GenerateKey(rand.Reader)
	root := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	der, err := x509.CreateCertificate(rand.Reader, root, root, rootPub, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	ca := save("ca", "CERTIFICATE", der)
	addresses := map[string]string{"115": "10.1.0.1", "120": "10.2.0.1", "e04": "10.3.0.1"}
	build := func(local string, serial int64) *privateMesh {
		c := config{Fleet: strings.Repeat("a", 64), Members: []string{"115", "120", "e04"}, Local: local, Network: addresses}
		_, peers, err := configure(c)
		if err != nil {
			t.Fatal(err)
		}
		pub, priv, _ := ed25519.GenerateKey(rand.Reader)
		template := &x509.Certificate{SerialNumber: big.NewInt(serial), DNSNames: []string{meshName(local)},
			NotBefore: root.NotBefore, NotAfter: root.NotAfter, KeyUsage: x509.KeyUsageDigitalSignature,
			ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth}}
		cert, err := x509.CreateCertificate(rand.Reader, template, root, pub, rootKey)
		if err != nil {
			t.Fatal(err)
		}
		key, _ := x509.MarshalPKCS8PrivateKey(priv)
		m, err := newMesh(c, peers, ca, save(local, "CERTIFICATE", cert), save(local+".key", "PRIVATE KEY", key))
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	a, b, wrong := build("115", 2), build("120", 3), build("e04", 4)
	if _, err := a.channel(netip.MustParseAddr("10.9.0.1"), false); err == nil {
		t.Fatal("unlisted peer accepted")
	}
	if _, err := a.dial(t.Context(), "tcp", "127.0.0.1:443"); err == nil {
		t.Fatal("arbitrary route accepted")
	}
	backend, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer backend.Close()
	src, _ := b.channel(a.local, false)
	for _, peer := range []*privateMesh{wrong, a} {
		client, _ := peer.channel(b.local, true)
		left, right := net.Pipe()
		left.SetDeadline(time.Now().Add(2 * time.Second))
		right.SetDeadline(time.Now().Add(2 * time.Second))
		go bridge(right, src, backend.Addr().String())
		conn := tls.Client(left, client)
		if peer == wrong {
			_, _ = conn.Write([]byte("wrong worker"))
			if _, err := conn.Read(make([]byte, 1)); err == nil {
				t.Fatal("certificate for a different peer accepted")
			}
			left.Close()
			continue
		}
		go func() {
			dst, err := backend.Accept()
			if err == nil {
				defer dst.Close()
				io.Copy(dst, dst)
			}
		}()
		if _, err := conn.Write([]byte("inner TLS bytes")); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 15)
		if _, err := io.ReadFull(conn, buf); err != nil || string(buf) != "inner TLS bytes" {
			t.Fatal("authenticated bridge did not preserve bytes")
		}
		left.Close()
	}
}
