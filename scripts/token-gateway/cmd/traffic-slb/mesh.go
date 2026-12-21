package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"time"
)

// The outer TLS channel authenticates both private addresses and node IDs.
// Inner HTTPS still verifies the public hostname and terminates at the edge.
const meshPort = 23445
const edgeAddress = "127.0.0.1:19843"

type privateMesh struct {
	local    netip.Addr
	byIP     map[netip.Addr]string
	byRoute  map[string]netip.Addr
	identity *tls.Config
}

func meshName(id string) string { return "worker-" + id + ".traffic.internal" }

func newMesh(c config, peers map[string]string, ca, cert, key string) (*privateMesh, error) {
	bad := errors.New("unverified mesh")
	if c.Local == "" || len(c.Network) != len(peers) || peers[c.Local] != edgeAddress {
		return nil, bad
	}
	m := &privateMesh{byIP: make(map[netip.Addr]string), byRoute: make(map[string]netip.Addr)}
	for id, route := range peers {
		ip, err := netip.ParseAddr(c.Network[id])
		if err != nil || !ip.Is4() || !ip.IsPrivate() || m.byIP[ip] != "" {
			return nil, bad
		}
		m.byIP[ip] = meshName(id)
		if id == c.Local {
			m.local = ip
		} else {
			m.byRoute[route] = ip
		}
	}
	pem, err := os.ReadFile(ca)
	roots := x509.NewCertPool()
	if err != nil || !roots.AppendCertsFromPEM(pem) {
		return nil, bad
	}
	pair, err := tls.LoadX509KeyPair(cert, key)
	if err != nil || !exactIdentity(pair.Leaf, meshName(c.Local)) {
		return nil, bad
	}
	for _, usage := range []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth, x509.ExtKeyUsageServerAuth} {
		if _, err := pair.Leaf.Verify(x509.VerifyOptions{Roots: roots, KeyUsages: []x509.ExtKeyUsage{usage}}); err != nil {
			return nil, bad
		}
	}
	m.identity = &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{pair}, RootCAs: roots,
		ClientCAs: roots, ClientAuth: tls.RequireAndVerifyClientCert, SessionTicketsDisabled: true}
	return m, nil
}

func exactIdentity(leaf *x509.Certificate, name string) bool {
	return leaf != nil && !leaf.IsCA && len(leaf.DNSNames) == 1 && leaf.DNSNames[0] == name
}

func (m *privateMesh) channel(ip netip.Addr, client bool) (*tls.Config, error) {
	name := m.byIP[ip]
	if name == "" || ip == m.local {
		return nil, errors.New("unexpected peer")
	}
	cfg := m.identity.Clone()
	if client {
		cfg.ServerName = name
	}
	cfg.VerifyConnection = func(cs tls.ConnectionState) error {
		if len(cs.VerifiedChains) == 0 || !exactIdentity(cs.PeerCertificates[0], name) {
			return errors.New("unexpected identity")
		}
		return nil
	}
	return cfg, nil
}

func (m *privateMesh) dial(ctx context.Context, _, route string) (net.Conn, error) {
	d := net.Dialer{Timeout: 4 * time.Second}
	if route == edgeAddress {
		return d.DialContext(ctx, "tcp4", edgeAddress)
	}
	ip := m.byRoute[route]
	cfg, err := m.channel(ip, true)
	if err != nil {
		return nil, err
	}
	d.LocalAddr = net.TCPAddrFromAddrPort(netip.AddrPortFrom(m.local, 0))
	dialer := tls.Dialer{NetDialer: &d, Config: cfg}
	return dialer.DialContext(ctx, "tcp4", netip.AddrPortFrom(ip, meshPort).String())
}

func (m *privateMesh) start(ctx context.Context) error {
	listener, err := net.ListenTCP("tcp4", net.TCPAddrFromAddrPort(netip.AddrPortFrom(m.local, meshPort)))
	if err != nil {
		return err
	}
	context.AfterFunc(ctx, func() { listener.Close() })
	// Drain existing channels independently of the accepting socket.
	slots := make(chan struct{}, 128)
	go func() {
		for {
			conn, err := listener.AcceptTCP()
			if err != nil {
				return
			}
			cfg, err := m.channel(conn.RemoteAddr().(*net.TCPAddr).AddrPort().Addr().Unmap(), false)
			if err != nil {
				conn.Close()
				continue
			}
			select {
			case slots <- struct{}{}:
				go func() {
					defer func() { <-slots }()
					bridge(conn, cfg, edgeAddress)
				}()
			default:
				conn.Close()
			}
		}
	}()
	return nil
}

func bridge(raw net.Conn, cfg *tls.Config, edge string) {
	defer raw.Close()
	peer := tls.Server(raw, cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if peer.HandshakeContext(ctx) != nil {
		return
	}
	local, err := net.DialTimeout("tcp4", edge, 3*time.Second)
	if err != nil {
		return
	}
	defer local.Close()
	// Close both directions promptly on a cancelled upload or dropped stream.
	go func() {
		io.Copy(local, peer)
		local.Close()
	}()
	io.Copy(peer, local)
}
