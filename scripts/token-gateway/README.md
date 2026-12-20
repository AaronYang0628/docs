# Paired request relay — secondary candidate

This is a standalone candidate binary, separate from the synthetic test
service and its credentials. It has no default hostname, peers, certificates
or DNS mutations. Host configuration belongs to the private operations
repository under `services/token-secondary/`. Candidate acceptance and
publishing a production address are separate operations.

Run with Go 1.25 or later from this directory:

```bash
go test -mod=readonly ./...
go vet -mod=readonly ./...
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/token-gateway .
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/token-sni ./cmd/ingress
```

Default tests use generated, disposable identities and loopback HTTPS servers.
`TestPrivateLink` is opt-in, requires paired private systemd test units, and
refuses to upload until both links return the expected fixture marker. Its
in-memory backend accepts a reserved `.invalid` Host only. No model provider
or cloud API is involved. The edge checks the configured Host and SNI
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

`cmd/ingress` is the source-limited validation listener. It forwards intact
TLS handshakes for the two exact hostnames to distinct loopback services and
rejects all other names. Cleartext requests for the production Host receive
an HTTPS redirect. It accepts one configured source IP, not general user
traffic. Keep the current primary as the sole DNS destination until a separate
production release has been accepted and explicitly authorized.
