# Traffic SLB — production request routing

All five public fronts use this scheduler. [Gateway components](../../README.md)
run as systemd services; the [Traffic dashboard](../../../token-traffic/README.md)
is a separate k3s workload. Use `ops-private/services/token-fleet/` for deployment.
The local tests below must not target any serving front or interrupt its feed.

The resolver chooses a **front**. The front terminates HTTPS and chooses a
**worker** once per HTTP request, including each stream on a single HTTP/2
connection. This must happen *before* the edge concurrency gate. Sending
requests to another origin after the edge has already refused them is too
late. Building this binary does not activate any listener on an ECS.

```text
DNS -> public front -> loopback SLB :23443
                       |-> local edge :19843
                       `-> private mTLS :23445 -> peer loopback edge :19843
                           selected edge -> its own mTLS returns -> paired origin
```

The response still traverses the original public front. A 3 Mbps front cannot
deliver 6 Mbps to its clients by moving work elsewhere. For a saturated public
link, place a sufficiently provisioned independent L7 ingress before the 3 Mbps
workers or distribute connections before they reach the constrained link.
Never plan on hauling uploads through a second public 3 Mbps link. The pool
does not increase upstream quotas or the shared origin's capacity.

## Reproduce locally from `scripts/token-gateway`

```sh
go test -mod=readonly -race ./cmd/traffic-slb
SLB_ACCEPTANCE=1 GOMAXPROCS=4 go test -mod=readonly -race -count=1 -v -run '^TestFiveFrontAcceptance$' ./cmd/traffic-slb
go run -mod=readonly ./cmd/traffic-slb -simulate
node ../token-traffic/fleet-demo.cjs 3 --slb > /tmp/opencode/traffic-slb.html
```

Simulation uses the actual selection function. The fixtures are not
production measurements. An HTTP/2 test multiplexes 36 concurrent, held-open
streams on one local connection, checks first events, exact request identities,
two destinations and no rejection. Another test sends 18 concurrent uploads
through each of two independent fronts using the same load sample. Both
prefer 120, but it can accept only 24; 115 takes the remaining 12 without
duplicating a payload. Other tests cover 4:5 serial weights,
pressure, queue limits, timeouts, cancellation, withdrawal, invalid membership
and no application-level retry on a dropped response or backend 503.

The opt-in five-front test builds the gateway without fetching dependencies,
starts five pairs of disposable edge/origin processes, and uses a synthetic
TLS application. HTTP/2 clients hold 60 SSE responses across five connections.
The scheduler uses the actual mTLS identity checks and byte bridge over local
pipes for peer hops. The fixture verifies body integrity, equal distribution
at equal pressure (12 slots per worker), overload before and after the next
measurement, cancellation at the application, no replay and a masked WebSocket
exchange through a remote worker. This is neither a cloud capacity guarantee
nor an authenticated provider test.

## Selection and observability

* Request weights are independent of AliDNS percentages. Zero drains the
  worker. No registration or route is inferred from a client, DNS lookup,
  aggregate telemetry or HTTP header. A staged entry cannot join the pool.
* On each new request, consider fresh, directly probed peers with spare slots.
  Pressure is the higher of occupied slots / limit and measured host transmit
  rate / planning budget. Exclude peers more than 10 percentage points above
  the least loaded eligible peer. A worker at 85% or more also yields to any
  cooler peer below 85%. Only then use smooth weighted round robin, scaling
  the configured weights by headroom. Zero weight is always a drain.
  The threshold applies at selection time, not to historical request ratios.
  For example, 18/24 versus 0/24 directs the next 16 simultaneous streams
  to the idle peer, bringing the gap down from 75 to 8.3 percentage points.
* A front reserves a slot immediately and holds it through response streaming
  or upgrade. It discounts its own outstanding requests from the latest edge
  and origin gauges to estimate other fronts' demand. Estimates from different
  fronts are **not** a global lock. The existing paired gates are authoritative.
  Gauge lag, simultaneous arrivals on multiple fronts or a shared upstream
  error can still produce 503s. The fixture does not prove multi-front capacity.
* With no free worker, at most 32 requests wait up to 200 ms for a slot before
  local 503. For known-length POSTs to `/v1/responses`, `/v1/chat/completions`
  and `/v1/messages` the front uses HTTP/1.1 `Expect: 100-continue` on the
  worker hop. Only an explicit edge-gate refusal (`503`, connection close,
  `X-Relay-Admission: full`) **before** any 100 or body read permits one
  immediate alternate choice. Avoid the full worker for 200 ms. No second
  wait, body buffering or replay. A transport error, origin rejection,
  application 503 or interrupted stream never triggers diversion. Use matching
  edge binaries before enabling a front. An older edge cannot signal a refusal.
* `127.0.0.1:23444/metrics` distinguishes SLB queue rejections, forwarded
  final backend 503s, transport failures and per-worker outstanding/assigned
  counts. `slb_diverted_total` counts pre-upload diversions **from** a worker.
  `slb_requests_total` counts only the final worker, once headers or an error
  arrive. An edge gate refusal increments that edge's rejection counter even
  if another worker ultimately serves the request. Cross-check SLB counters
  before interpreting edge refusals as client-visible 503s. HTTP probes are not
  scheduled user requests, but will appear in downstream gateway totals.

## Integration boundary

120, e04 and e05 use dedicated SNI routers. 115 uses the shared test-aware
router and keeps its experimental SNI separate. Only those four routers use
the `-slb` permit described below. On 47, shared HAProxy checks the scheduler
and local compression backend for the exact production SNI, with the original
Web passthrough as final fallback. Use the host-specific procedure in
`primary-mode.md` there; deleting a permit is not a HAProxy control.

`-check -routes <file> -state <file>` validates a local pair without HTTP
checks or binding ports. The private fleet projector generates both
schemas. Membership and generation are fixed per process; only numeric
measurements and policy weights are refreshed. A healthy measurement expires
in 35 seconds; an independent direct `GET /health` expires in 25 seconds.
Malformed updates cannot extend freshness. A complete feed outage eventually
rejects new requests rather than guessing capacity. The SNI router's opt-in
`-slb` mode checks `http://127.0.0.1:23444/ready` every two seconds. It defaults
to the local edge until ready, bypasses on stale state, failed checks or a
failed front dial, and never retries after sending a ClientHello. A full but
healthy pool is not a bypass signal. Existing TLS connections stay pinned.
If an already verified gateway returns the exact `503 relay busy` health
response and fresh slot counts corroborate saturation, it remains excluded
from dispatch until a successful probe. For up to 25 seconds after that busy
probe it can preserve front readiness, preventing an overloaded pool from
triggering direct ingress. A generic 503, transport failure, expired state or
withdrawal does not qualify. No failed peer is revived by a busy response.

The optional listener requires a trusted certificate for the front, exact SNI
and Host for `token.72602.space`. The local worker is on loopback 19843.
Peer targets are dedicated private channels terminating **directly at edge
TLS**, with logical ports 23001 (47), 23002 (115), 23003 (120), 23004–23099
(e04–e99). Without `network` these are real loopback forwards. With
`"network":{"115":"10.1.0.1","120":"10.2.0.1"}` in a two-member routes
file, the logical targets are mapped internally to private TCP 23445. The
listener binds only the verified private IPv4 address of `local`. Every
member needs its own direct path, including after adding/removing a node.
Use `-mesh-ca`, `-mesh-cert` and `-mesh-key` even for `-check` in this mode.
The private CA directly issues separate server+client leaves with the sole
DNS SAN `worker-<id>.traffic.internal`. TLS 1.3 verifies the exact expected
identity in both directions, including the accepted peer's source address.
The receiving side can only connect to its own loopback edge on 19843.
The backend TLS client verifies the production hostname. Never route a peer
back through this listener, public DNS, port 443, the test path or the
control/metrics endpoints. This build does not issue certificates or
provision cloud routes, firewall rules or security groups.

`cmd/ingress -slb` requires an empty root-owned regular file with mode 0644
at `/etc/traffic-slb/public-enabled`. On top of `/ready`, it independently
verifies the local scheduler's public TLS chain, production name and at least
24 hours of remaining validity. The direct edge remains the default on startup,
missing permit, untrusted certificate or failed readiness. Remove the permit
to stop new handoffs immediately, without restarting the router. Existing
connections must drain before replacing any serving process. A staging
certificate is never eligible for public handoff.

Before expanding a rollout validate private bandwidth and peer identity, authenticated
telemetry distribution, front power loss, shared-origin saturation, concurrent
front contention, per-host and aggregate memory, client address handling,
login/OAuth/Helper, SSE, cancellation and WebSocket upgrades. Plan a direct
SNI bypass and drain in-flight streams on rollback. A worker retiring from
service must be drained from **both** the L7 policy and DNS, with room for
cached traffic. Building or testing this package installs no production unit,
DNS writer or automatic rollout.
