---
name: token-test-72602-operations
description: Use only for the isolated token-test.72602.space compression experiment on ecs-lc-99 and 72602-minipc, including its test-only WireGuard and SSH paths.
---

# Token compression experiment

## Ownership

- Follow the SSH Alias Contract. Run from `72602-minipc` only. Before each
  session verify `hostname` and `ssh -G ecs-lc-99` (115.29.224.174:22).
  Stop on mismatch. The host also serves the live RillMesh 115 gateway;
  this skill owns only the isolated experiment. Never use production ECS,
  production backends, or candidate production services from this skill.
- Keep `/etc/token-test/role`, test credentials, the test network namespace,
  synthetic response handler, WireGuard peer, and test certificates isolated.
  Do not repurpose test units or grant them production data access. Candidate
  production work belongs to `token-secondary-72602-operations`.
- Source: `~/Ops/rillmesh/scripts/token-test/` on minipc. Start with that
  directory's README. Run offline tests from this independent Go module.
  `token-secondary-direct` owns the shared SNI router; do not change it or
  its nftables rules during experiment work. `token-test-edge` owns the
  test hostname and its distinct certificate.
  `token-test-origin` on minipc decodes the test stream. `token-test-link`
  owns only the test WireGuard interface, with minipc's end in its own netns.
  The separate `token-test-return` user unit can carry the same wire protocol
  through a loopback-only SSH reverse forward when UDP is unavailable.
- Authenticate clients with the dedicated transport-test credential. The
  default `/v1` routes return synthetic responses. An explicitly authorized,
  short-lived `token-test-bigmodel` unit on minipc can serve `/glm/v1` and
  `/raw/glm/v1`. Its owner-only Unix socket connects the isolated decoder to
  the fixed official BigModel HTTPS Chat Completions endpoint for `glm-5.4`.
  Use only the separate, time-limited test credential via systemd
  `LoadCredential`. Never configure a generic upstream, including the
  production Sub2API ClusterIP or `token-beta` (which shares production).
  Never copy production credentials, keys, requests, or certificates.

## Read and verify

Check the units, listeners, public DNS and TLS status. Check tunnel handshake
age and counters only, never show private keys or tokens. Use synthetic
requests to verify integrity, response streaming and cancellation. Avoid
logging request bodies, authorization headers, query strings and responses.
Keep test credentials in private files outside this repository.

## Change and rollback

State the scope and rollback before changes. Validate the Go build, tests
and unit files. Update only the test release and its units. Revert to the
previous release or stop `token-test-bigmodel`, then disable the edge,
return forward, origin and test links in that order. Remove only test-owned
interfaces and the test namespace.
Leave public DNS and cloud firewall ownership with the operator of the test
account. Never modify production tunnels, services or routes for this test.
