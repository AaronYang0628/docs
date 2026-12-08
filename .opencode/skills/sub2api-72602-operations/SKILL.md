---
name: sub2api-72602-operations
description: Use ONLY when operating Sub2API or its dedicated Redis in the 72602 cluster, including /sub2api-release upgrade, GitOps upgrades, safe database backups, admin diagnostics, account scheduling, user RPM or concurrency controls, model availability, and exact-account balance recharge.
---

# Sub2API 72602 Operations

Operate the `application/sub2api` deployment only in the 72602 cluster. Delegate live work to `72602-k3s-maintainer`; use the `sub2api-admin_*` MCP tools for authenticated application operations and Kubernetes/ArgoCD tools for deployment state.

## Fixed 72602 facts

- GitOps manifest: `manifests/sub2api-argocd.yaml` in the docs repository.
- Chart source: the maintained colleague chart at `https://github.com/ben-wangz/k8s-at-home/tree/main/application/sub2api/chart`, mirrored through `oci://ghcr.io/aaronyang0628/helm-chart-mirror/sub2api`.
- OCI chart: `oci://ghcr.io/aaronyang0628/helm-chart-mirror/sub2api`.
- Last verified release on 2026-09-05: chart `0.1.12`, application `0.2.1`, and Linux amd64 image digest `sha256:86d605217e7ebdb60a70316a458446cd51c2da207a8b2128661a2cb9caaf9aab`. This is historical evidence, not a release target.
- Treat chart version, `appVersion`, tag, image digest, ArgoCD revision, and Pod image as dynamic. Resolve them from the GitOps manifest, published OCI chart, ArgoCD Application, and running Pod for every release check.
- PostgreSQL is intentionally shared in the `database` namespace. Sub2API owns the `sub2api` database/user inside that instance; the PostgreSQL initialization values mentioning n8n are not a Sub2API incident and must not trigger repeated investigation.
- Sub2API uses its own Redis workload, not `storage/redis-shared`. Treat the application and its `sub2api-redis` data as one operational unit.
- Git owns Helm/deployment configuration. PostgreSQL owns the database and Redis owns scheduler/cache state.

## Release Check And Upgrade

Use `helm-chart-mirror-operations` for upstream discovery and chart publication. Do not change the cluster until the requested chart is published to GHCR and has passed the anonymous pull check.

### Check Mode

For a read-only release check, report:

1. Latest stable upstream application release, resolved from GitHub Releases; ignore drafts and prereleases.
2. Latest published mirror chart, its `appVersion`, and the Linux amd64 image digest.
3. GitOps `targetRevision`, ArgoCD observed revision/health, and the running Pod image digest.
4. Whether an update is needed and the expected next chart version, marked provisional until the mirror update script resolves it.
5. Any open update PR, update/publish workflow result, or GHCR publication blocker.

Do not dispatch a workflow, create a backup, change Git, sync ArgoCD, or access Secrets in check mode.

### Upgrade Preview And Confirmation

Before every release mutation, state the exact target, current value, proposed value, blast radius, and rollback. For a cluster upgrade, the preview must also name the backup scope and resulting GitOps change.

- Chart publication blast radius: the immutable mirror package, Helm index, GHCR OCI artifact, and Pages index. Roll back with a new mirror revert PR; never delete or overwrite a published chart.
- Cluster upgrade blast radius: one rolling replacement of `application/sub2api`, automatic forward-only migrations, and the application/Redis dependencies. Roll back deployment configuration with a new Git revert; a database rollback requires isolated restore and deliberate configuration switching.
- A request for `publish` or `upgrade` starts discovery and the preview. It is not confirmation. Obtain explicit confirmation after presenting the preview.
- If the generated PR resolves a different application version, chart version, or digest than the confirmed preview, stop and request confirmation of the exact new tuple.

### Confirmed Cluster Upgrade Path

After the mirror chart is published and anonymously verified:

1. Inspect the docs worktree and preserve unrelated changes.
2. Create exactly one new scoped backup before changing Git: the `sub2api` PostgreSQL database and mounted `/app/data` PVC only.
3. Keep the backup outside the repository; verify non-empty artifacts, `pg_restore --list`, archive listing, and SHA-256 checksums.
4. Change only `manifests/sub2api-argocd.yaml` `targetRevision` to the published chart version.
5. Run `git diff --check`, commit only the manifest, resolve the commit SHA with `git rev-parse`, and push.
6. Wait for ArgoCD automated sync. Verify ArgoCD `Synced/Healthy`, observed chart revision, rollout, Pod readiness/restarts, running image digest, Service endpoint, internal `/health`, and dedicated Redis readiness.
7. Update the Sub2API runbook with the verified release, backup location, Git commit, rollback, and verification facts. Do not invent migration details.
8. Stop after verification. Do not add unrelated service work.

### Helper Integration

The production Helper UI is a separate workload. Its Deployment and Service
are rendered through this Application's `extraDeploy` values, its data is on
the independent `sub2api-helper-data` PVC, and its `/_helper` route is managed
by a separate Ingress. Preserve those resources during chart upgrades.

After a Sub2API upgrade, verify the Helper Deployment and PVC remain healthy,
`/_helper/healthz` succeeds, and the public browser document contains the
expected Helper injection markers. Request `/` with `Accept: text/html` to
exercise that route; requests without an HTML `Accept` value use the original
Sub2API page. Request public settings with `Accept: application/json` and
confirm it has no `data-sub2api-helper-native` injection marker. Keep `/` on
`sub2api-web` and API/model paths direct to `sub2api`. The production
`session_binding_enabled` setting is unverified; native Helper admin actions
must continue to fail closed when it is true or unknown.

## Boundaries

- Internal admin endpoint: `http://sub2api.application.svc.cluster.local:8080`.
- Public verification endpoint: `https://token.72602.space`.
- Authentication uses the dedicated `application/sub2api-mcp` Secret key `admin-api-key`. The MCP process receives it through `SUB2API_ADMIN_API_KEY`; never place it in `opencode.json`.
- The deployed application is authoritative for runtime state. Git owns Helm/deployment configuration, while PostgreSQL and Redis own admin settings and scheduler state.
- Never read, print, return, or store administrator passwords, JWTs, API keys, provider credentials, OAuth codes, cookies, or storage credentials.
- Use `sub2api-admin_read` only for its reviewed GET route allowlist. The MCP exposes no generic authenticated write tool.
- Before every mutation, state the exact target, current value, proposed value, blast radius, and rollback. Obtain explicit user confirmation after showing this preview.
- Generate one stable UUID or equivalent 16-128 character idempotency key before recharge. Keep and reuse that same key if the result is uncertain; never generate a new key for a retry.
- Other dedicated changes are set operations without confirmed backend idempotency replay. Re-read current state before retrying them.
- Report the exact `verified` or `accepted_unverified` outcome for every dedicated change. Never rewrite an unverified accepted response as success.

## Upgrade and backup safety

- Before any image/chart change that can run migrations, back up only the `sub2api` PostgreSQL database and the mounted `/app/data` PVC. Do not dump the whole shared PostgreSQL instance.
- Keep the backup outside the repository. Verify `pg_restore --list` and SHA-256 checksums before changing Git.
- Use a non-secret pipeline. Never print a Secret, password, JWT, API key, provider credential, or storage credential. Validate a streamed dump inside the PostgreSQL container when client-side `kubectl exec -i` I/O is unreliable; do not repeat a failing stream blindly.
- Verified upgrade backups are historical evidence only. Generate a new timestamped backup directory for every image or chart change.
- Roll back deployment configuration with a new Git revert. `kubectl rollout undo`, deleting PVCs, or deleting Secrets is not a database rollback. Because migrations are forward-only, a true database rollback requires restoring the dump to an isolated database and then switching configuration deliberately.
- Resolve every version, digest, and commit SHA by command. Never hand-type a full SHA or image digest into a release marker.

## Balance Recharge

Balance is a USD-style internal credit in Sub2API, not a declared fiat currency account.

1. Require an exact email address and positive amount from the user.
2. Call `sub2api-admin_preview_recharge`. The server fuzzy-searches but accepts only one exact normalized email match.
3. Report the matched email, immutable user ID, status, current balance, amount, and expected balance.
4. Ask the user to confirm that exact tuple. Do not treat an earlier ambiguous request as confirmation.
5. Call `sub2api-admin_recharge` with the exact email and ID, operation `add`, an audit note, and the stable idempotency key. Never recharge through user `update`.
6. If the call times out or returns an uncertain result, inspect the user and balance history first. Retry only with the same idempotency key.
7. Report the tool's exact `verified` or `accepted_unverified` outcome, before/after balances, balance-history evidence, and any verification warning. Never rewrite `accepted_unverified` as success.

Do not use `set` or `subtract` as recharge operations. Do not recharge inactive users unless the user explicitly confirms the inactive status.

## Limits And Model Availability

Sub2API does not provide a configurable per-model RPM limit.

- User RPM: `PUT /api/v1/admin/users/:id` with `rpm_limit`; use `sub2api-admin_update_user_limits` after exact email/ID verification.
- User concurrency: the same user route with `concurrency`. Existing requests retain acquired slots.
- Group RPM: update the group `rpm_limit`. A group limit applies per user in that group, not per model.
- User/group override: `PUT /api/v1/admin/groups/:id/rpm-overrides`; this endpoint is not exposed by this MCP. Use the admin UI until a dedicated, reviewed tool is added.
- `rate_multiplier` changes billing, not request rate.

For temporary model unavailability, call `sub2api-admin_model_control_options` first and identify the model's actual scheduling boundary:

- Dedicated account: set that account `schedulable=false` with `sub2api-admin_set_account_schedulable`. This disables every model on the account. Roll back with `schedulable=true`.
- Restricted channel: remove the exact model from the channel model/pricing list only while `restrict_models=true`; preserve the previous channel payload for rollback. This MCP does not mutate channels, so use the admin UI.
- Composite model: disable the exact composite route and preserve its prior state. This MCP does not mutate composite routes, so use the admin UI.
- Shared or passthrough account: do not remove a model mapping and assume it is blocked; fallback or passthrough can still serve it.
- `models_list_config` only changes discovery output. It does not block direct requests and must never be reported as a model disable.

Scheduling changes affect new requests only. They do not cancel requests or streams already in progress. If the model spans multiple accounts, channels, or routes, enumerate and confirm every affected target before mutation.

## Verification

After application-level changes:

1. Re-read the changed user, group, account, channel, or route through the admin API.
2. Check `/health` and relevant account availability or ops metrics.
3. For model availability changes, make an authenticated request to the exact model and verify the intended rejection or recovery without exposing the user API token.
4. For Kubernetes changes, verify ArgoCD health and rollout separately; do not patch Git-owned resources as a second ownership path.
5. Update the Sub2API runbook through `hugo-doc-maintainer` with commands, rollback, and verified behavior.
