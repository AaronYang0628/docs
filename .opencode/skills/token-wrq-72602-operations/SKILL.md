---
name: token-wrq-72602-operations
description: Use for the production RillMesh 120 (wrq) dedicated ingress, paired origin, return links, certificate, limits and metrics.
---

# RillMesh 120 · dedicated ingress

Use `token-fleet-72602-operations` and the private `~/Ops/rillmesh` checkout
on `72602-minipc`. Start with `AGENTS.md`, `docs/source-handoff.md` and
`services/token-fleet/e05-public/README.md`. The stable ID is `120`;
`token-wrq` is the installed service prefix.

1. Read `./rillmesh status --json` and `./rillmesh release status --node 120 --json`.
   Verify `hostname`, `ssh -G ecs-wrq-99`, exact `root@120.55.74.105:22`
   and the pinned ED25519 key with `sh services/token-wrq/check-alias`.
   Use the pinned fleet SSH helpers. Stop on mismatch; never substitute `ecs-99`.
2. Check `token-wrq-direct` (`-dedicated -slb`), `traffic-slb`, the public
   permit and `/ready`, and the private edge. Keep the 120 identities,
   links, limits and metrics independent from 115. Check certificate
   renewal via `token-wrq-cert.timer` and the SLB certificate timer.
3. From `services/token-wrq/`, run `sh verify-private.sh` for both mTLS
   returns and `python3 -IB verify-ingress.py` for TLS, web and API routes.
   Verify pairing, live dispatch counters and fresh `wrq-load.json` data.

Describe the change, impact and rollback before mutation. Traffic and DNS
changes require explicit authorization. Follow the per-site fleet procedure
for worker withdrawal, DNS drain when replacing the public listener, and
new-connection bypass. Restore only verified backups while drained and
recheck both paths before rejoining. Use the certificate and cloud skills
for their resources; never expose credentials, bodies or authentication data.
