# Token gateway — five production ingress nodes

`token.72602.space` serves API and web requests. For the separate Kuma-authenticated
monitoring UI and Node.js API, start with the [Traffic deployment guide](../token-traffic/README.md).
The panel does not proxy business traffic.

| Component | Source | Production role |
|---|---|---|
| Public TLS router | `cmd/ingress` or shared HAProxy on 47 | Selects the scheduler or local fallback for **new connections** by SNI and readiness |
| [L7 scheduler](cmd/traffic-slb/README.md) | `cmd/traffic-slb` | Terminates TLS on loopback, selects an eligible local or private peer worker **per request** before edge admission |
| Paired relay | `.` | The selected edge compresses eligible uploads; its own minipc origin validates and forwards them to the application |
| Restricted feed receiver | `cmd/traffic-feed` | Receives the scheduler state on 47; this is not the dashboard HTTP server |

The five fronts are 47 (ay), 115, 120, e04 (yh) and e05 (rxt). These are
systemd services, not part of the Traffic Pod. See `ops-private/services/token-fleet/`
for inventory and installation (`README.md`), per-host identity and bypass
(`e05-public/README.md`), shared HAProxy (`primary-mode.md`) and acceptance
gaps (`TODO.md`). Use the matching service prefix and independently verified
host for each node. Never reuse the isolated `token-test` service for production.

For the optional SLB handshake, only an edge whose concurrency gate is
already full can send `X-Relay-Admission: full` before accepting an upload.
It closes that HTTP/1.1 hop without requesting the body. An admitted edge
sends `100 Continue` and strips the private handshake before forwarding.
The origin and edge strip the admission marker from application responses.

Building these binaries does not install units, set credentials, activate
listeners or publish DNS. Public exposure and worker membership are separate.

Run with Go 1.25 or later from this directory:

```bash
go test -mod=readonly ./...
go vet -mod=readonly ./...
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/token-gateway .
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/token-sni ./cmd/ingress
CGO_ENABLED=0 go build -mod=readonly -trimpath -o /tmp/opencode/traffic-slb ./cmd/traffic-slb
```

Default tests use generated, disposable identities and loopback HTTPS servers.
`TestPrivateLink` is opt-in, requires paired private systemd test units, and
refuses to upload until both links return the expected fixture marker. Its
in-memory backend accepts a reserved `.invalid` Host only. No model provider
or cloud API is involved. The edge checks the configured Host and SNI
and compresses unencoded JSON POST bodies of known size (32 KiB to 10 MiB, inclusive)
on Chat Completions, Responses and Messages. Small, unknown-length,
pre-encoded and other requests pass through without the relay codec.
The link requires TLS 1.3 and mutually verified identities from a dedicated
CA. The origin validates the entire framed body before forwarding it to a
fixed private HTTPS destination with the public hostname verified. Response
chunks are flushed immediately. A second private dial can be attempted only
when the first TCP connection has not been established.

`relay_threshold_bytes` on each loopback metrics endpoint reports the
effective minimum (32768 bytes). For a lower threshold, drain and upgrade
the origin first, then the edge. Roll back in reverse order so a new edge
never sends smaller frames to an older decoder.

Optional loopback-only counters measure admitted requests, in-flight and
rolling peak concurrency, transport errors, local busy rejections, invalid
frames and upstream 5xx responses (counted at the origin only). The
byte counters include only completed encoded uploads and exclude protocol
overhead. They do not represent provider token usage, total interface traffic
or the request share of other gateways.

`cmd/ingress` has three mutually exclusive modes. `-allow-file` restricts
validation to one IPv4 address. The active `-direct-test` service accepts
explicit host overrides from any IPv4 source on the existing HTTP/HTTPS
ports, with no two-hour timeout. Its separate nftables table blocks direct
access to the internal listeners. A systemd readiness notification enables
the redirect only after both listeners are bound. The two exact SNI names
go to distinct loopback services, unknown names are rejected, and HTTP for
the production Host redirects to HTTPS. The same protected listener serves
the production DNS share for 115. Drain DNS and connections before
stopping it, including for a rollback.

For a new dedicated IPv4 machine use `-dedicated` under a separate systemd
notify unit. It binds 80 and 443 directly, redirects only the production
host and sends only that SNI to the local scheduler when `-slb` is enabled,
permitted and healthy, otherwise to the local edge on 19843. It rejects the
experiment name on both ports. Never use this mode on the shared 115 host.
The independent WRQ origin sets `TOKEN_LIMIT_INSTANCE=wrq`, uses its own
`token-wrq-limit` state directory and `limit-wrq.sock`, and requires a
dedicated trust root, two separate return identities and its own leafs.

On Linux, dedicated routers built with the stall guard and started with
`-slb` set `TCP_USER_TIMEOUT` to five minutes on accepted HTTPS sockets.
This limits outstanding unacknowledged or zero-window sends without imposing
a response deadline on healthy, quiet SSE or WebSocket sessions.

The fleet build also accepts dedicated slots `e04`–`e99` (at most
ten entries in the inventory). A slot such as `e04` must match both
`/var/lib/token-e04-limit` and `limit-e04.sock`. Its private test uses
`CANDIDATE_LINK_INSTANCE=e04`; both ends derive the same loopback returns
`21041` and `21045`. Each slot has a separate origin and link identity.
The existing 115/120 paths stay compatible. The base slot number plus the
inventory entry is not a command to connect, issue a certificate or publish.

Both relays default to 12 in flight without configuration. The production
origin's systemd-activated local socket accepts versioned 8–24 changes from
the Uptime observer UID only. The edge reads and acknowledges the current
setting over a separate HTTP transport on the existing mTLS link; only the
fixed internal Host can reach this read-only endpoint. New admissions honor
a lower limit without interrupting streams. Ordinary bodyless GET/HEAD bursts
can wait up to 500 ms per hop (32 waiting per hop); uploads and upgrades do
not queue. Read both live limits before planning capacity. To exercise the memory ceiling on a
disposable local fixture: `RELAY_LOAD_TEST=1 GOMEMLIMIT=320MiB GOMAXPROCS=2 go test -mod=readonly -run '^TestMaximumRelayLoad$' .`.

## Single-client validation (no DNS change)

Run from the docs repository root in an interactive terminal. The client makes
a direct TCP connection to the selected IP and uses `token.72602.space` for
Host, SNI and strict TLS. On `72602-minipc` it also checks the installed
115 or 120 leaf against that entry's local public certificate. It never follows
redirects, falls back to another IP or retries inference.

```bash
python3 -IB scripts/token-gateway/probe.py --entry 115
python3 -IB scripts/token-gateway/probe.py --entry 120
python3 -IB scripts/token-gateway/probe.py --entry 115 --call --pad
```

The first two commands check health only. The third prompts for a Sub2API user
key, lists models, and asks for confirmation before one billable streaming
request. Select a Chat Completions model or add `--protocol responses` for
Responses. `--model ID` skips discovery. `--pad` adds insignificant JSON
whitespace to reach the 32 KiB compression threshold without enlarging the user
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
