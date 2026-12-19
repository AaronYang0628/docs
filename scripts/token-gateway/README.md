# Paired request relay — local integration build

This is a standalone candidate binary, separate from the synthetic test
service and its credentials. It has no default hostname, peers, certificates,
DNS integration or deployment manifest. It is not active on any ingress.

Run with Go 1.25 or later from this directory:

```bash
go test -mod=readonly ./...
go vet -mod=readonly ./...
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/token-gateway .
```

Tests use generated, disposable identities and loopback HTTPS servers. No
model provider or cloud API is involved. The edge checks the configured Host
and compresses unencoded JSON POST bodies of known size (128 KiB to 10 MiB)
on Chat Completions, Responses and Messages. Small, unknown-length,
pre-encoded and other requests pass through without the relay codec.
The link requires TLS 1.3 and mutually verified identities from a dedicated
CA. The origin validates the entire framed body before forwarding it to a
fixed private HTTPS destination with the public hostname verified. Response
chunks are flushed immediately. A second private dial can be attempted only
when the first TCP connection has not been established.

Optional loopback-only counters measure requests and relay failures. The
byte counters include only completed encoded uploads and exclude protocol
overhead. They do not represent provider token usage, total interface traffic
or the request share of other gateways.

Release prerequisites include an approved production endpoint, independent
link credentials, certificate renewal, cancellation and failover tests,
coverage of non-model routes (including OAuth and WebSockets), and real
ingress counters. Keep the current primary as the sole DNS destination until
these checks pass and an operator explicitly changes the allocation.
