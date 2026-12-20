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

`cmd/ingress` has two mutually exclusive modes. `-allow-file` restricts
validation to one IPv4 address. The active `-direct-test` service accepts
explicit host overrides from any IPv4 source on the existing HTTP/HTTPS
ports, with no two-hour timeout. Its separate nftables table blocks direct
access to the internal listeners. A systemd readiness notification enables
the redirect only after both listeners are bound. The two exact SNI names
go to distinct loopback services, unknown names are rejected, and HTTP for
the production Host redirects to HTTPS. Public DNS still advertises 47 only.

## Single-client validation (no DNS change)

Run from the docs repository root in an interactive terminal. The client makes
a direct TCP connection to the selected IP and uses `token.72602.space` for
Host, SNI and strict TLS. On `72602-minipc` it also checks the installed 115
leaf against the dedicated local public certificate. It never follows
redirects, falls back to another IP or retries inference.

```bash
python3 -IB scripts/token-gateway/probe.py --entry 115
python3 -IB scripts/token-gateway/probe.py --entry 115 --call --pad
```

The first command checks health only. The second prompts for a Sub2API user
key, lists models, and asks for confirmation before one billable streaming
request. Select a Chat Completions model or add `--protocol responses` for
Responses. `--model ID` skips discovery. `--pad` adds insignificant JSON
whitespace to cross the compression threshold without enlarging the user
prompt. It is not a representative compression or latency benchmark. Omit
it for a small normal request. To select the normal production entry for a
separate call use `--entry 47`. No system hosts file changes are involved.

### Windows CMD and DSH

For a no-cost HTTPS check in an interactive CMD window:

```bat
curl.exe -q -4 --noproxy "*" --resolve token.72602.space:443:115.29.224.174 -sS -o NUL -w "IP=%{remote_ip} HTTP=%{http_code}\n" https://token.72602.space/health
```

For system-resolver clients, edit `%SystemRoot%\System32\drivers\etc\hosts`
as administrator, adding just `115.29.224.174 token.72602.space`. Flush
with `ipconfig /flushdns`, reconnect the client, and repeat the check without
`--resolve` to see the remote IP. Keep the normal domain, production user
key and model. Bypass proxies or remote DNS for this name. Remove the
override, flush DNS and reconnect to restore ordinary resolution.
