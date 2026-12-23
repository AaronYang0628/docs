# Ops Agent Runtime

This OpenCode instance runs as the `application/ops-agent` Deployment in the
72602 k3s cluster. Do not tell the user to quit or restart a local OpenCode
process after changing `opencode.json`, agents, skills, plugins, or other
startup configuration.

Every running 72602 middleware has a service-specific skill under
`.opencode/skills/`. Before operating a named service, load its
`<service>-72602-operations` skill and follow its fixed ownership, read,
mutation, verification, and rollback path. If no skill exists, create the
coverage entry before routine operation. Do not repeat a full architecture or
deployment investigation when the skill already records the fact; investigate
only verified drift and write the corrected fact back to the owning skill.

## SSH Alias Contract

Use only the canonical SSH aliases listed for the execution host below. They
are SSH config aliases, not DNS names; use `ssh -G <alias>` to validate
configuration and an SSH connection to test reachability. Never run
`getent hosts` against an alias.

| Execution host | ZJLAB target | 72602 target | Production ECS | Additional allowed ECS aliases |
|---|---|---|---|---|
| `zjlab-ubuntu` | `zjlab-ubuntu-local` | `72602-minipc-proxy` | `ecs-99` | — |
| `72602-minipc` | `zjlab-ubuntu-proxy` | `72602-minipc-local` | `ecs-99` | `ecs-lc-99`, `ecs-wrq-99`, `ecs-yh-99`, `ecs-rxt-99` |

The five RillMesh production entries are `47` (`ecs-99`), `115` (`ecs-lc-99`),
`120` (`ecs-wrq-99`), `e04` (`ecs-yh-99`) and `e05` (`ecs-rxt-99`).
On `72602-minipc` use `token-fleet-72602-operations` and the pinned RillMesh
helpers. Verify `hostname`, `ssh -G`, the exact root destination, port and
host key before each connection. Stop on any mismatch; never substitute `ecs-99`.
Keep service identities, tunnels, metrics, certificates and keys independent.
The `115` and `120` host contracts remain `115.29.224.174:22` and
`120.55.74.105:22` respectively. Use the secondary and WRQ skills for their
host-specific checks. Only `token-test-72602-operations` covers the isolated
experiment on `115`. Never connect its workload, credentials or network
namespace to production data.

Read current state from `~/Ops/rillmesh/rillmesh status --json` on minipc;
do not infer traffic from historical allocations. DNS, automatic DNS mode and
request weights are independent. Alias access and previous approvals do not
authorize new traffic or DNS changes. Require explicit scope and tested rollback.

The `local` aliases are direct connections from the matching host or private
network. The `proxy` aliases use the approved forwarding path, which may be a
direct ECS jump or an ECS loopback reverse listener. Detect the execution host
with `hostname` before selecting an alias. The unqualified aliases `zjlab`,
`zjlab-backup`, and `minipc` are not part of this contract.

For the ZJLAB `dev` MaaS or NewAPI reverse relay, load
`zjlab-relay-operations` before inspecting or changing either SSH Secret,
relay Pod, reverse listener, or model forwarding path.

After a startup configuration change, validate the files and restart the
managed workload with:

```sh
kubectl -n application rollout restart deployment/ops-agent
kubectl -n application rollout status deployment/ops-agent --timeout=300s
```

Then verify authenticated `GET /api/info` returns HTTP 200 with OpenCode 2.x or
later, and confirm the live merged config. A restart is unnecessary for ordinary
documentation, manifest, or application source changes that OpenCode does not
load at startup.
