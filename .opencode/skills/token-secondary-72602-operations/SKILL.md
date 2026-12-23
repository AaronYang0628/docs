---
name: token-secondary-72602-operations
description: Use for the production RillMesh 115 (lc) gateway, paired origin, certificate and SNI separation from the independent token-test workload.
---

# RillMesh 115 · shared listener

Run on `72602-minipc`. Load `token-fleet-72602-operations` and read
`~/Ops/rillmesh/AGENTS.md`, `docs/source-handoff.md` and
`services/token-fleet/e05-public/README.md` in that repo. Historical names
`token-secondary` and `-direct-test` do not mean this host is offline.

1. Check `./rillmesh status --json` and `./rillmesh release status --node 115 --json`.
   Verify `hostname`, `ssh -G ecs-lc-99`, root destination `115.29.224.174:22`
   and the pinned host key using `services/token-secondary/check-alias`.
   Use the fleet SSH helpers. Stop on mismatch; never substitute `ecs-99`.
2. `token-secondary-direct` preserves distinct production and experiment
   SNI, redirects 443/80 to 19848/19849 and guards those listeners with
   nftables. Never install a dedicated 80/443 unit or start the old verification
   listener here. Check the scheduler, loopback edge, paired limits and
   `token-secondary-acme.timer` independently of the test identity.
3. From `services/token-secondary/` run `sh verify-private.sh` for both
   mTLS returns and `python3 -IB verify-ingress.py --direct` for public
   TLS and routes. The latter selects the destination, not the actual worker.
   Verify routing via live dispatch counters.

Describe the change, impact and rollback before mutation. Obtain explicit
approval for traffic changes. Follow the fleet drain and restore procedure;
verify the test process, distinct certificates and redirect rules before and
after. On failure restore the prior verified production files only while
drained. Never route production data through `token-test` or share credentials.
Use `token-test-72602-operations` for that workload and `aliyun-72602-operations`
for cloud operations. Keep keys, headers, request bodies and raw logs private.
