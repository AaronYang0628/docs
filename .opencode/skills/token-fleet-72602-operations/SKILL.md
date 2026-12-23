---
name: token-fleet-72602-operations
description: Use for the five production Token gateways and request scheduling in 72602, including traffic-slb, e04/yh, e05/rxt, host telemetry, worker drain and direct fallback.
---

# Token fleet

The source of truth is the private `AaronYang0628/rillmesh` project.
On `72602-minipc`, read `~/Ops/rillmesh/AGENTS.md` and `docs/source-handoff.md`
in that checkout. Run `~/Ops/rillmesh/rillmesh status --json` for read-only
snapshots. Exit 3 means partial data; exit 0 is not a deployment health check.
All gateway paths below are relative to RillMesh. Never edit the legacy
runtime copy, which installed systemd units may still be using.
For the `rillmesh.72602.space` panel or its Pod, also use `uptime-kuma-72602-operations`.
For visual-only tasks, follow `docs/ui-handoff.md` in RillMesh and use offline fixtures.
Deploying Hugo or restarting the dashboard does not deploy a gateway.

All five fronts serve production: 47 (ay) uses shared HAProxy, 115 preserves
the independent test SNI, and 120, e04 (yh) and e05 (rxt) use dedicated routers.
Read `services/token-fleet/{README.md,TODO.md,e05-public/README.md,primary-mode.md}`
in the private repository. Recheck live state; never run isolation procedures
on those fronts. `traffic-slb-observe@` collects the display counters;
`traffic-slb-feed@` supplies live scheduling state. Do not interrupt feeds
to diagnose a stale dashboard.

Run from `72602-minipc`. Use the pinned `slb_stage.metadata` and `remote`
helpers in `~/Ops/rillmesh/services/token-fleet/` for each connection;
verify the local hostname, SSH alias, host key and remote identity. Only
`ecs-yh-99` and `ecs-rxt-99` are expansion machines. Use the existing
secondary, WRQ, HAProxy and Aliyun skills for their respective resources.

Read the private fleet README and current DNS, direct unit flags, certificate
identity and renewal, paired limits, fresh telemetry and `/ready`. Private
port 23445 requires individual TLS identities and exact direct peer paths.
Only loopback can reach 23443/23444. Never expose a staging certificate, use
the experiment with production data or run staging probes on a serving front.

Before a change describe the exact scope and rollback. Require operator
authorization for traffic changes. Keep DNS and automatic mode independent.
Verify both returns, public TLS and health, login, Helper, authentication,
streaming tests, cancellation, no replay, and fallback before expanding a
canary. Drain active streams before replacing a serving process. Roll back
new connections to the direct path first and keep the old workers available
until streams drain. Verify the real dispatch counters and public endpoints.
Keep private material on its owning host. No credential, body, IP or user
identity in diagnostics. Record the release and rollback in the private runbook.
