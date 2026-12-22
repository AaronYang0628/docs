---
name: token-fleet-72602-operations
description: Use for the 72602 private Token scheduler, e04/yh and e05/rxt gateways, their telemetry, direct fallback and authorized public canary.
---

# Token fleet

Run from `72602-minipc`. Use the pinned `slb_stage.metadata` and `remote`
helpers in `~/Ops/ops-private/services/token-fleet/` for each connection;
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
