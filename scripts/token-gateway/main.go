package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func private(s string) bool {
	ap, err := netip.ParseAddrPort(s)
	return err == nil && ap.Port() > 0 && (ap.Addr().IsPrivate() || ap.Addr().IsLoopback())
}

func pool(path string) *x509.CertPool {
	data, err := os.ReadFile(path)
	roots := x509.NewCertPool()
	if err != nil || !roots.AppendCertsFromPEM(data) {
		log.Fatal("invalid link trust store")
	}
	return roots
}

func clientTLS(edge bool, publicHost string, roots *x509.CertPool, client tls.Certificate) *tls.Config {
	cfg := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: publicHost}
	if edge {
		cfg.MinVersion = tls.VersionTLS13
		cfg.ServerName = "relay-origin.internal"
		cfg.RootCAs = roots
		cfg.Certificates = []tls.Certificate{client}
	}
	return cfg
}

func originTLS(roots *x509.CertPool) *tls.Config {
	return &tls.Config{
		MinVersion: tls.VersionTLS13,
		ClientCAs:  roots,
		ClientAuth: tls.RequireAndVerifyClientCert,
		VerifyConnection: func(c tls.ConnectionState) error {
			if len(c.VerifiedChains) == 0 {
				return errors.New("unverified client")
			}
			return c.VerifiedChains[0][0].VerifyHostname("relay-edge.internal")
		},
	}
}

func main() {
	mode := flag.String("mode", "", "edge or origin")
	host := flag.String("host", "", "public HTTPS hostname")
	listen := flag.String("listen", "", "listen IP:port")
	peer := flag.String("peer", "", "private destination IP:port")
	backup := flag.String("backup", "", "optional second private IP:port for a failed edge TCP dial")
	cert := flag.String("cert", "", "server certificate file")
	key := flag.String("key", "", "server key file")
	ca := flag.String("link-ca", "", "dedicated private link CA file")
	clientCert := flag.String("client-cert", "", "edge link certificate")
	clientKey := flag.String("client-key", "", "edge link key")
	metrics := flag.String("metrics", "", "optional loopback-only metrics IP:port")
	flag.Parse()
	edge := *mode == "edge"
	bind, err := netip.ParseAddrPort(*listen)
	if err != nil || bind.Port() == 0 || (!edge && (*mode != "origin" || !private(*listen))) ||
		!private(*peer) || (*backup != "" && (!edge || !private(*backup))) ||
		*host == "" || strings.ContainsAny(*host, "/:@? #\\") || *cert == "" || *key == "" {
		log.Fatal("invalid or incomplete relay configuration")
	}
	roots := pool(*ca)
	serverTLS := &tls.Config{MinVersion: tls.VersionTLS12}
	var client tls.Certificate
	if edge {
		client, err = tls.LoadX509KeyPair(*clientCert, *clientKey)
		if err != nil {
			log.Fatal("invalid edge identity")
		}
	} else {
		serverTLS = originTLS(roots)
	}
	dialer := net.Dialer{Timeout: 3 * time.Second}
	link := &http.Transport{
		TLSClientConfig:    clientTLS(edge, *host, roots, client),
		DisableCompression: true, ResponseHeaderTimeout: 600 * time.Second,
		IdleConnTimeout: 60 * time.Second, TLSHandshakeTimeout: 8 * time.Second,
		MaxIdleConnsPerHost: 12,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			conn, err := dialer.DialContext(ctx, network, *peer)
			if err != nil && *backup != "" && ctx.Err() == nil {
				return dialer.DialContext(ctx, network, *backup)
			}
			return conn, err
		},
	}
	var stats counters
	if *metrics != "" {
		addr, err := netip.ParseAddrPort(*metrics)
		if err != nil || !addr.Addr().IsLoopback() || addr.Port() == 0 {
			log.Fatal("metrics must bind to loopback")
		}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprintf(w, "relay_requests_total %d\nrelay_failures_total %d\nrelay_encoded_total %d\nrelay_plain_bytes_total %d\nrelay_wire_bytes_total %d\n",
				stats.requests.Load(), stats.failures.Load(), stats.encoded.Load(), stats.plain.Load(), stats.wire.Load())
		})
		local := http.Server{Addr: *metrics, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
		go func() { log.Fatal(local.ListenAndServe()) }()
	}
	server := &http.Server{
		Addr: *listen, TLSConfig: serverTLS, Handler: relay(*host, *peer, edge, link, &stats),
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 600 * time.Second, IdleTimeout: 75 * time.Second,
		MaxHeaderBytes: 64 << 10, ErrorLog: log.New(io.Discard, "", 0),
	}
	stop, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	go func() {
		if err := server.ListenAndServeTLS(*cert, *key); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal("TLS listener unavailable")
		}
	}()
	<-stop.Done()
	ctx, done := context.WithTimeout(context.Background(), 600*time.Second)
	defer done()
	_ = server.Shutdown(ctx)
}
