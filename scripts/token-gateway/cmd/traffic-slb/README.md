# Traffic SLB — offline L7 prototype

The resolver chooses a **front**. The front terminates HTTPS and chooses a
**worker** once per HTTP request, including each stream on a single HTTP/2
connection. This must happen *before* the edge concurrency gate. Sending
requests to another origin after the edge has already refused them is too
late. Existing 47 passthrough, 115/120 listeners and DNS are not changed.

```text
DNS -> public front -> loopback SLB :23443
                    -> local edge :19843 OR private return to peer edge :19843
                    -> that edge's own compression, mTLS and paired origin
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
go run -mod=readonly ./cmd/traffic-slb -simulate
node ../token-traffic/fleet-demo.cjs 3 --slb > /tmp/opencode/traffic-slb.html
```

Simulation uses the actual selection function. The fixtures are not
production measurements. An HTTP/2 test multiplexes 36 concurrent, held-open
streams on one local connection, checks first events, exact request identities,
two destinations and no rejection. Other tests cover 4:5 serial weights,
pressure, queue limits, timeouts, cancellation, withdrawal, invalid membership
and no application-level retry on a dropped response or backend 503.

## Selection and observability

* Request weights are independent of AliDNS percentages. Zero drains the
  worker. No registration or route is inferred from a client, DNS lookup,
  aggregate telemetry or HTTP header. A staged entry cannot join the pool.
* Only fresh, directly probed peers with spare slots participate. The score
  is the configured weight multiplied by estimated free capacity. Pressure
  is the higher of occupied slots / limit and observed host transmit rate /
  planning budget. At 85% pressure the worker yields to cooler peers. Healthy
  workers at equal pressure use smooth weighted round robin.
* A front reserves a slot immediately and holds it through response streaming
  or upgrade. It discounts its own outstanding requests from the latest edge
  and origin gauges to estimate other fronts' demand. Estimates from different
  fronts are **not** a global lock. The existing paired gates are authoritative.
  Gauge lag, simultaneous arrivals on multiple fronts or a shared upstream
  error can still produce 503s. The fixture does not prove multi-front capacity.
* With no free worker, at most 32 requests wait up to 200 ms for a slot before
  local 503. No upload is read into a retry buffer. An accepted inference is
  never sent to a second backend on a 503, connection loss or SSE interruption.
* `127.0.0.1:23444/metrics` distinguishes SLB queue rejections, forwarded
  backend 503s, transport failures and per-worker outstanding/assigned counts.
  A backend 503 alone does not identify whether an edge, origin or application
  rejected it. Cross-check existing paired counters. HTTP probes are not
  scheduled user requests, but will appear in downstream gateway totals.

## Integration boundary

`-check -routes <file> -state <file>` validates a local pair without TLS keys,
HTTP checks or binding ports. The private fleet projector generates both
schemas. Membership and generation are fixed per process; only numeric
measurements and policy weights are refreshed. A healthy measurement expires
in 35 seconds; an independent direct `GET /health` expires in 25 seconds.
Malformed updates cannot extend freshness. A complete feed outage eventually
rejects new requests rather than guessing capacity.

The optional listener requires an independent front certificate, exact SNI
and Host for `token.72602.space`. The local worker is on loopback 19843.
Peer targets are dedicated private channels terminating **directly at edge
TLS**, with loopback ports 23002 (115), 23003 (120), 23004–23099 (e04–e99).
The backend TLS client verifies the production hostname. Never route a peer
back through this listener, public DNS, port 443, the test path or the
control/metrics endpoints. No forwarding path or certificate is provisioned
by this build.

Before any rollout validate private bandwidth and peer identity, authenticated
telemetry distribution, front power loss, shared-origin saturation, concurrent
front contention, per-host and aggregate memory, client address handling,
login/OAuth/Helper, SSE, cancellation and WebSocket upgrades. Plan a direct
SNI bypass and drain in-flight streams on rollback. A worker retiring from
service must be drained from **both** the L7 policy and DNS, with room for
cached traffic. No production unit, DNS writer or automatic rollout is installed.
