+++
title = "Ops"
description = "GitOps upgrades and daily operations for Sub2API"
+++

### Web Page
[<i class="fa-solid fa-link"></i> sub2api web page (https://token.72602.space)](https://token.72602.space)

### Current Release

```bash
argocd app get ops-docs --hard-refresh
argocd app get sub2api --hard-refresh

kubectl -n argocd get application sub2api \
  -o jsonpath='{.spec.source.repoURL}{"\nchart="}{.spec.source.chart}{" "}{.spec.source.targetRevision}{"\nimage.tag="}{.spec.source.helm.parameters[?(@.name=="image.tag")].value}{"\n"}'

kubectl -n application get deployment sub2api \
  -o jsonpath='{range .spec.template.spec.containers[*]}{.name}{"="}{.image}{"\n"}{end}'

kubectl -n application get pods,svc,ingress,pvc
kubectl -n application get certificate,certificaterequest,order,challenge
```

The expected values are OCI chart `0.1.39`, application `0.2.34`, image
`ghcr.io/wei-shaw/sub2api@sha256:70f4b78c30e96d9adc1bc6f327a7a75a199cd62148345ead45fd9d7699f636e4`
(Linux amd64),
namespace `application`, and host
`token.72602.space`. The application PVC is `10Gi`; the Redis PVC is `8Gi`
with AOF enabled. Both use `local-path` and `RWO`.

### Verified upgrade: 2026-12-31 (chart 0.1.39 / application 0.2.34)

Upstream stable `v0.2.34` was released on 2026-12-31
([official release](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.34)).
Release behavior includes improved unavailable-account classification,
OpenAI WebSocket scheduling and failover with invalid-prompt security evidence,
protocol compatibility, Gemini image billing deduplication, and alert-silence
fixes. A model denied by a channel pricing restriction now returns HTTP 404
`model_not_found` instead of HTTP 503.

Mirror PR #30 merged as `3b1e634c36177f3f5edbce278d08a19587d6645d`. Chart
`0.1.39` / app `0.2.34` has OCI digest
`sha256:203d533dfd3c35aae00cc9531ee772d4e5d7a972963bcdc13488d5536a71bd9f`
and package SHA-256
`e4586d71ce7c8357ae9a922cc20efda0e462c4f45b393d16bc3dfbc628e9c9a5`.
Update PR Chart CI and Mirror CI succeeded; merged main Chart CI and Mirror CI,
GHCR Publish, and Pages succeeded. An independent anonymous OCI pull and public
Helm index match. The Linux amd64 application image is
`ghcr.io/wei-shaw/sub2api@sha256:70f4b78c30e96d9adc1bc6f327a7a75a199cd62148345ead45fd9d7699f636e4`.

GitOps commit `50a984535d2e76aea5eca588c6f24a79eca1122c` changed only
`manifests/sub2api-argocd.yaml`, updating `targetRevision` from `0.1.38` to
`0.1.39`. Backup artifacts and validation are recorded in
[Backup & Restore](../backup/). The parent `ops-docs` reconciled the deployment
commit; child `sub2api` chart `0.1.39` was `Synced/Healthy`, operation
`Succeeded`. Deployment was 1/1; the Pod was Ready with 0 restarts and its
runtime image ID matched the target digest. Internal endpoint `10.42.0.51`
returned HTTP 200 from `/health`. Redis StatefulSet was 1/1 Ready with two
reported restarts.

The Helper Deployment was 1/1 with a Ready Pod and 0 restarts; its PVC was
Bound, and public `/_helper/healthz` returned HTTP 200. HTML root requested with
`Accept: text/html` returned HTTP 200 with exactly two
`data-sub2api-helper-native` markers; public settings requested with
`Accept: application/json` returned HTTP 200 with none. Ingress routes `/` to
`sub2api-web`, API/model paths to `sub2api`, and `/_helper` to
`sub2api-helper`.

Release `0.2.34` adds
`backend/migrations/255_recreate_ops_alert_silences.sql`, which creates or
recreates `ops_alert_silences` and its lookup index. Production execution was
not confirmed.

Deployment rollback is a new Git revert to chart `0.1.38`. Database recovery
requires an isolated restore followed by a deliberate configuration switch.

### Verified upgrade: 2026-12-27 (chart 0.1.38 / application 0.2.33)

Upstream stable `v0.2.33` was released on 2026-12-27
([official release](https://github.com/Wei-Shaw/sub2api/releases/tag/v0.2.33)).
Release notes cover the consolidated safety-refusal lockout and refusal
classification, Gemini native search per-query pricing, reset-link domain
allowlisting, Claude signed thinking block passthrough, and fixes for streaming
failover, protocol conversion, and billing.

Chart mirror PR #29 merged as `3583d7a6c94af2b65a8f04f6e97c535cac52560c`.
Chart `0.1.38` / app `0.2.33` has OCI digest
`sha256:f0e395213063cd6230ce765a7a720fdba12f10776089f7376d4d7c0e92239f11`,
and package SHA-256
`f2367ff6535cd7a03ce9530f156208eee8a3bdd92c4530123626d86f3685ba24`. Publish
and Pages workflows succeeded; the public index and anonymous OCI pull agree.
The Linux amd64 application image is
`ghcr.io/wei-shaw/sub2api@sha256:6df01dfa185746d03080e301502e8ee25839fc4d06a2c01c115e052a4c3f1d7d`.

GitOps commit `1f2f1154e9625d27fb46979bdc347f48d5083225` changed only
`manifests/sub2api-argocd.yaml`, updating `targetRevision` from `0.1.37` to
`0.1.38`. Parent `ops-docs` and child `sub2api` were `Synced/Healthy`; the child
observed chart `0.1.38`. Deployment was 1/1. Pod
`sub2api-5c9ccbbbd-tcnl8` was Ready with 0 restarts, and its runtime image ID
matched the target digest. Internal endpoint `10.42.0.245:8080` and public
`/health` returned HTTP 200. Dedicated Redis was 1/1 Ready with two historical
restarts. The Helper was 1/1 Ready with 0 restarts, its PVC was Bound, and
public `/_helper/healthz` returned HTTP 200. HTML root with `Accept: text/html`
had two `data-sub2api-helper-native` markers; JSON settings had none. Ingress
routes `/` to `sub2api-web`; API and model routes go to `sub2api`.

The source diff from `v0.2.32` adds exactly
`backend/migrations/254_allow_8k_image_usage.sql`. It changes
`usage_logs_image_billing_size_check` to allow image size `8K` while retaining
video exceptions, with the constraint added `NOT VALID`. Production execution
of this migration was not confirmed.

Deployment rollback is a new Git revert to chart `0.1.37`. Database recovery
requires restoring into an isolated database followed by a deliberate
configuration switch.

### Verified upgrade: 2026-12-22 (chart 0.1.37 / application 0.2.32)

Upstream stable `v0.2.32` was published at `2026-12-22T03:05:24Z`. Mirror PR
#28 merged at `a7c52349fcfebd748d38dfe49e23c059200cc74e`. Candidate commit
`04295ce0c438f0e9d746981505ff157ea21b462a` passed Chart CI run `50964507428`
and Mirror CI run `50964507332`; Publish run `50964816765` and Pages run
`50964816869` succeeded. Chart package SHA-256 is
`af206cc0c4218b425eec8f6cd3ef09bf602c22c4782815898be6a0191f78facd`; OCI
manifest digest is
`sha256:a499356346413b6527f0aba337e166e3d5b7f1f7f2e9f2ce8947d2d71bb7e7f7`.
The Linux amd64 application image is
`ghcr.io/wei-shaw/sub2api@sha256:abc40071117fc63695d76b5224d9ba01f118b2437be66223096187606cc9af33`.

GitOps commit `fefc52af0b1eebcf835bbcf3b392a6a05689bce0` changed only
`targetRevision` from chart `0.1.36` to `0.1.37`. Backup artifacts and
validation are recorded in [Backup & Restore](../backup/). Parent and child
Applications were `Synced/Healthy`, operation `Succeeded`; the child target and
observed chart were `0.1.37`. Deployment was 1/1; Pod
`sub2api-7c7dffbb4d-tc4s5` was Ready with 0 restarts and its image ID matched
the target digest. Internal Service endpoint `10.42.0.217:8080` returned
`{"status":"ok"}` from `/health`; dedicated Redis was 1/1 Ready at
`10.42.0.16:6379`, and Sub2API, Helper, and Redis PVCs were Bound. Public root,
settings, Helper health, and Sub2API health returned HTTP 200; public settings
reported `0.2.32`, HTML root had two Helper markers, and JSON settings had none.
The Helper remained 1/1 Ready with 0 restarts and `/_helper/healthz` returned
HTTP 200.

Release notes include Claude Opus/Sonnet 5.6 and Bedrock global inference,
customizable composite no-account errors, expanded Kimi/GLM/MiniMax models and
fallback pricing, and fixes to Codex OAuth/Responses, Antigravity routing, and
MiniMax image and usage behavior. Billing corrections include Kimi fallback and
cache pricing and free `glm-4.6v-flash`. Tree comparison found no backend or
migrations SQL file changes between `v0.2.31` and `v0.2.32`; no migration is
asserted. Deployment rollback is a new Git revert of
`fefc52af0b1eebcf835bbcf3b392a6a05689bce0` to chart `0.1.36`. Database
recovery requires an isolated restore followed by a deliberate configuration
switch.

### Sync From Git

`argocd/ops-docs` owns `manifests/sub2api-argocd.yaml` from
`https://github.com/AaronYang0628/docs.git`. Reconcile the Git parent before the
OCI Helm child:

```bash
git -C /home/aaron/Ops/docs fetch origin main
argocd app get ops-docs --hard-refresh
argocd app sync ops-docs --revision main
argocd app wait ops-docs --sync --health --timeout 300

argocd app get sub2api --hard-refresh
argocd app sync sub2api
argocd app wait sub2api --sync --health --timeout 600
```

Do not apply `manifests/sub2api-argocd.yaml` directly as a second ownership
path.

### Rolling Upgrade

#### Verified upgrade: 2026-12-02

Upstream stable `v0.2.27` was released at `2026-12-02T08:35:24Z`. Mirror PR #23
merged as `998d9847c73e436522a9007b315cae5d3604d8e6`; check runs `46893532966`
and `46893533355`, publish run `46893738392`, and Pages run `46893737540`
passed. Anonymous OCI pull digest was
`sha256:3ec525e5a654460617c069a86c0e9922aab40fff028769b195e7fa685c629eda`;
the OCI package and Pages download both had SHA-256
`bc16efcd7026300d8024284cae9457f74bb389c53534d3fafff76b8e84005916`. The
index and catalog show chart `0.1.32` / app `0.2.27`. GitOps commit
`d9ba7e6e517ce45df0836097c86b7bee146d82ef` changed only `targetRevision`
from `0.1.31` to `0.1.32`.

The backup and runtime verification are recorded in
[Backup & Restore](../backup/). Parent and child Applications were
`Synced/Healthy`, operation `Succeeded`; Deployment was 1/1 and Pod
`sub2api-6f9bbcc8f-zhqld` was Ready with 0 restarts and the expected image
digest. The Service endpoint `10.42.0.77:8080` returned `{"status":"ok"}`;
Redis was 1/1 at `10.42.0.16:6379`, and both data PVCs remained Bound with
their existing UIDs. Public settings reported `0.2.27` with Google OAuth
enabled. Seventy public `/health` samples from `13:54:21Z` through `13:57:49Z`
all returned HTTP 200 with `ok`. The Helper retained its existing Pod UID and
runtime digest. Deployment rollback is a new Git revert of
`d9ba7e6e517ce45df0836097c86b7bee146d82ef` to chart `0.1.31`; database
recovery requires an isolated restore and deliberate configuration switch.

### Verified upgrade: 2026-12-08 (chart 0.1.33 / application 0.2.28)

Upstream `v0.2.28` was released at `2026-12-07T09:49:17Z`. Mirror PR #24
merged as `e2623981e56f1f8b0f34b0f9cc588e73bae9ada8`; Chart CI, Mirror CI,
Publish, and Pages succeeded. An independent anonymous Helm OCI pull and Pages
download matched source package SHA-256
`20385b5dda257ecdd972056345255ecab1c52ae01af26e20e8512e7bdf6f511e`; the OCI
manifest digest was
`sha256:9748c44d19df1010d8629ffbe3b5cbbe89d2286d6fe1f4ca8622fe88e2522440`.
The upgrade backup and artifact hashes are recorded in
[Backup & Restore](../backup/).

GitOps commit `7e6e5fe140b0a4e8ce19c6403d7d17c808cc7d45` changed only
`targetRevision`, from chart `0.1.32` to `0.1.33`. Both `ops-docs` and
`sub2api` Applications were `Synced/Healthy`, operations `Succeeded`.
Deployment rollout was 1/1; the Ready Pod had 0 restarts and its image ID
matched Linux amd64 image
`ghcr.io/wei-shaw/sub2api@sha256:411412a99dc35c75b3f6269d156f1ac4dcc9b3efe5a106bc3acbf747490dd04b`.
The ready Service endpoint `10.42.0.109:8080` returned `{"status":"ok"}` from
internal `/health`. Redis was 1/1 ready with a ready endpoint and Bound PVC; it
had two prior restarts. Public settings reported app `0.2.28`; public `/health`
returned HTTP 200 without a version field. The Helper remained unchanged at
version `0.2.27`; see [Sub2API Helper](#sub2api-helper) for its checks and
route ownership.

Migration `243_ollama_cloud_channel_monitor_provider.sql` idempotently extends
the two channel-monitor provider CHECK constraints to include `ollama_cloud`;
it contains no DML. No other migration was added between app `0.2.27` and
`0.2.28`. Chat Completions forwarded to Anthropic API Key now defaults to
prompt caching via `cache_control`, which can change billable cached tokens.
Clients can disable it with `cache_control: false` or `null`.

To roll back deployment configuration, create a new Git revert of
`7e6e5fe140b0a4e8ce19c6403d7d17c808cc7d45` to chart `0.1.32` and reconcile
the parent and child Applications. Migrations are forward-only; database
recovery requires restoring the backup into an isolated database followed by a
deliberate configuration switch.

### Verified upgrade: 2026-12-13 (chart 0.1.34 / app 0.2.29)

Upstream `v0.2.29` was published on `2026-12-12`. It adds GPT-6.3 Astra
support, an OpenAI API Key custom-relay service-tier billing setting, and OAuth
quota-reset window options. Source comparison `v0.2.28..v0.2.29` changed 88
files and added no SQL migration files; no specific migration is asserted.
Mirror PR #25 merged as `f3f6f2638e577fa87277881155020dada1a36d5e`. The update
workflow, chart and Mirror consistency CI, merge push CI, Publish, and Pages
workflows succeeded. The chart OCI digest is
`sha256:82d72805ffbd15fb4c0aaa55aae38b2b0274adf97832c858712c5db2b714b2f4`;
an independent anonymous pull matched package SHA-256
`54cdef6c92bf97416aee9fbe21a548704f1edb838160fa4101b0e3db8472d8dd`. GitOps
commit `8c1ddc4e564b72b457db06a28aa015163964b750` changed only
`targetRevision` from `0.1.33` to `0.1.34`. Backup details and artifact hashes
are recorded in [Backup & Restore](../backup/).

Both `ops-docs` and `sub2api` were `Synced/Healthy` with successful operations.
The Deployment completed 1/1 with Pod `sub2api-d8cbc869c-kvmkn`, 0 restarts,
and the expected Linux amd64 image digest. The replacement became Ready before
the old Pod was removed; no continuous public sampling was performed during
rollout. Internal and public `/health` returned HTTP 200 `ok`; public settings
reported version `0.2.29`. Redis remained 1/1 Ready and the application and
Redis PVCs remained Bound with their existing UIDs. The Helper was unchanged
and remained healthy at version `0.2.27`; its public HTML root had exactly two
Helper injection markers and JSON settings had none.

Deployment rollback is a new Git revert to chart `0.1.33`. Migrations are
forward-only: never run the old application against a migrated live database.
For database recovery, restore the backup into an isolated database and
deliberately switch configuration.

### Verified upgrade: 2026-12-18 (chart 0.1.35 / application 0.2.30)

Upstream stable `v0.2.30` was released at `2026-12-17T09:22:25Z`. Mirror
[PR #26](https://github.com/AaronYang0628/helm-chart-mirror/pull/26) merged as
`4ccb52fbd877ffdd4e74e9825d749b5305b983f9`. Chart CI and Mirror CI for update
commit `3c6c01989d894d4d4ee844e8d2382d23c7e6cc06` passed (runs `50325475748`
and `50325475661`); merged main CI runs `50325935580` and `50325935453`,
Publish Sub2API chart run `50325935749`, and Pages run `50325935628` succeeded.
Chart `0.1.35` package SHA-256 is
`e16643a565a65c3aaa81153d21e8d72774e4664fe52ed351f05e41537b680bce`; OCI
digest is
`sha256:7c46eb52c091c930b25bc0c5db87a7733925ce41887ba97d91cd33e49caffb1a`.
The Linux amd64 application image is
`ghcr.io/wei-shaw/sub2api@sha256:f11975c400cb7137aab353739fb0d504b1d58c3af8464c2284cbac387083f3ab`.

GitOps commit `6a866fa734bba5d53a68a240d553dfa8dadfc839` changed only
`targetRevision` from `0.1.34` to `0.1.35`. Backup artifacts and validation are
recorded in [Backup & Restore](../backup/). Argo CD `ops-docs` was
`Synced/Healthy` at the deployment revision; `sub2api` target/status was
`0.1.35`, `Synced/Healthy`. Deployment generation and observed generation were
both `38`, with 1/1 available. Pod `sub2api-6bf5f47c6c-bz5gm`
(`bd215983-b017-4845-bc98-009b09c448ff`) had zero restarts and the expected
image digest. Service endpoint `10.42.0.149:8080` returned HTTP 200 from
internal `/health`. PVC `sub2api-data` remained Bound at `10Gi` with unchanged
UID `2e1ee8e1-866b-44eb-a8d9-40e9a43884b7`.

Dedicated Redis was 1/1 Ready at `10.42.0.16:6379`, with two historical
restarts. Helper remained 1/1 on its existing image, and its PVC retained UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`. Public `/health` returned HTTP 200
`ok`; public settings reported `0.2.30` and had no Helper marker, while HTML
root with `Accept: text/html` returned HTTP 200 with exactly two Helper
injection markers. No continuous rollout sampling was performed.

Release notes include a `/v1/files` and `video_read` bridge that is off by
default, prompt-cache and model compatibility, usage cleanup filter-preview,
and billing/stream fixes. Sub2API runs migrations automatically and they are
forward-only; no specific schema change is asserted here. To roll back the
release, create a Git revert of
`6a866fa734bba5d53a68a240d553dfa8dadfc839` to chart `0.1.34`. Database recovery
requires restoring the scoped backup into an isolated database and making a
deliberate configuration switch; do not use `kubectl rollout undo` as a
database rollback.

### Verified upgrade: 2026-12-21 (chart 0.1.36 / application 0.2.31)

Mirror PR #27 merged as `b705bfc6aa1170cc3cf71d5a9ae82c69b94f8f98`. Candidate
CI runs `50798927735` and `50798927790`, main push chart CI `50799750118` and
mirror CI `50799749967`, Publish `50799750041`, and Pages `50799750019`
succeeded. Chart package SHA-256 is
`865cb605a0189a883879ff50740e662af77b3b5cc922656520539df4df652dc6`; OCI
manifest digest is
`sha256:59bd1e8eff4fda9643f6e1de60a41b8e6c8b6acd29c88e1f86de2a26415140da`.
The Pages index, catalog, and package match. The Linux amd64 application image
is `ghcr.io/wei-shaw/sub2api@sha256:6a5f47f40c4906fca1819ce612a7fc4cd8a81cdc11721e0ebc14008d52aefba6`.

GitOps commit `33809eb22b6951a301468fe67cf577db08621813` changed only
`targetRevision` from `0.1.35` to `0.1.36`. Backup artifacts and validation are
recorded in [Backup & Restore](../backup/). Parent `ops-docs` and child
`sub2api` were `Synced/Healthy`, operation `Succeeded`. Deployment generation
and observed generation were both `39`; desired, updated, ready, and available
were all `1`, with `maxUnavailable: 0` and `maxSurge: 1`. Pod
`sub2api-5bc46795fb-5jcfz` started at `13:21:09Z`, was Ready with 0 restarts,
and its image ID matched the target digest. The Service endpoint
`10.42.0.210:8080` returned HTTP 200 `{"status":"ok"}` on three internal
`/health` checks. Redis was 1/1 Ready at `10.42.0.16:6379` with two historical
restarts; `sub2api-data` remained Bound with UID
`2e1ee8e1-866b-44eb-a8d9-40e9a43884b7`.

Public settings reported `0.2.31`. The Helper remained 1/1 Ready with 0
restarts and its PVC remained Bound with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; internal and public
`/_helper/healthz` returned HTTP 200. Public HTML root had exactly two Helper
markers and JSON settings had none. All 13 final public `/health` samples from
`13:34:43Z` through `13:37:46Z` returned HTTP 200 `{"status":"ok"}`. One
earlier public sample included version `0.2.30`; its timestamp and source
cannot be established. Because public traffic has multiple entry points, this
is an unattributed observation, not a confirmed rollout cause. The current
72602 ReplicaSet and EndpointSlice include only the new Pod; the old ReplicaSet
is 0/0.

Release `0.2.31` adds migration file
`backend/migrations/253_group_image_price_8k.sql`, which adds the nullable
`groups.image_price_8k DECIMAL(20,8)` column. Startup logs had no migration-253
mention, so execution is unconfirmed. Release notes include a selected fallback
price and image-multiplier billing changes. The Unix default process model is
Supervisor + Worker.

Deployment rollback is a new Git revert of
`33809eb22b6951a301468fe67cf577db08621813` to chart `0.1.35`. Database
recovery requires restoring the backup into an isolated database followed by a
deliberate configuration switch.

<p> <b>1.back up</b> PostgreSQL before changing chart or image values </p>

Use the [Backup & Restore](../backup/) runbook. Store the scoped backup outside
the repository and verify both artifacts before continuing. For the upgrade
completed on 2026-10-10, the backup was
`/home/aaron/Ops/backups/sub2api/upgrade-20261010T092354Z`; it contains only:

| Artifact | Size | SHA-256 |
|---|---:|---|
| `sub2api.dump` | 45,787,015 bytes | `0e0195256cccbbd985df5079f1d9e0998cd12cfe5e101ddcf471f01d4b767b5f` |
| `sub2api-data.tgz` | 4,665,673 bytes | `1068b2efe24639bfba000daa90e365c80fd7b874ffc4dea847a1d8e9626acd1e` |

`pg_restore --list` passed with 1,214 entries; listing the PVC archive passed
with 10 entries. Verify the saved artifacts with:

```bash
sha256sum \
  /home/aaron/Ops/backups/sub2api/upgrade-20261010T092354Z/sub2api.dump \
  /home/aaron/Ops/backups/sub2api/upgrade-20261010T092354Z/sub2api-data.tgz
pg_restore --list \
  /home/aaron/Ops/backups/sub2api/upgrade-20261010T092354Z/sub2api.dump
tar -tzf \
  /home/aaron/Ops/backups/sub2api/upgrade-20261010T092354Z/sub2api-data.tgz
```

Do not infer or claim a particular database migration ran.

For the verified 2026-10-14 upgrade, the backup directory was
`/home/aaron/Ops/backups/sub2api/upgrade-20261014T123853Z` (outside the
repository, directory mode `700`). It contained exactly the database dump and
`/app/data` archive, both mode `600`; `pg_restore --list` passed with 1,214
entries, archive listing passed with 10 entries, and SHA-256 recomputation
passed. See [Backup & Restore](../backup/) for artifact sizes and hashes.

For the verified 2026-11-08 upgrade, the backup directory was
`/home/aaron/Ops/backups/sub2api/upgrade-20261108T023944Z`, with exactly the
database dump and `/app/data` archive, both mode `600`. `pg_restore --list`
returned 1,231 entries, the archive listing returned 10 entries, and checksums
passed. See [Backup & Restore](../backup/) for artifact sizes and hashes.

For the verified 2026-11-11 upgrade, see [Backup & Restore](../backup/) for the
scoped backup artifacts and validation. Mirror PR #17 merged as
`1f12535c33d6602996cd34adc8222147244ee5ff`; the published chart package SHA-256
was `2c2c87dc8d8a362a7ef64632c8ec7eae1467f8358863b4afbb0e2925f3f1ff98`. An
anonymous OCI pull returned digest
`sha256:c380e605b8b0fae4bbc8f85976a160314ce1551329a767ee4972d3bbdd2e32aa`,
matching the repository package; the Pages index and catalog show the release.
GitOps commit `915e943088010bc50448aac8c8e9e71d8d21bd43` changed only
`targetRevision` from `0.1.25` to `0.1.26`.

<p> <b>2.update</b> the Git source </p>

Edit only the reviewed `targetRevision`, `image.tag`, or required values in
`manifests/sub2api-argocd.yaml`, then inspect and publish the change. For the
2026-10-10 upgrade, this manifest changed only at `targetRevision`. The chart
mirror package SHA-256 was
`2c82a680a66988ab034e7180d9b2871d49e69f9c4217ffc3173c3790230453d6`; an
anonymous Helm pull matched the package and index. Chart mirror PR #12 was
merged in commit `9f8a943e93a1fe4bf92b8ae381537538ea18a6fc`. The GitOps change
was committed and pushed as
`ee451e9025fa0ad6cd26e8a849db530693bbc6c8`.

For the 2026-10-14 upgrade, chart mirror PR #13 merged as
`440034baaaac6efc56eba1ae8c906a475f5f1518`. The chart package SHA-256 was
`718ff8e75d4e803d351da82e2d02161a86ac85178b8e569ce6b98f241672dccb`; an
independent anonymous Helm pull matched. Its GHCR OCI manifest digest was
`sha256:4f3fdb5942b218717099821597b29324f98400256adc560e11cc0b7922372fc8`.
Chart CI, Mirror consistency CI, Publish Sub2API chart, and Pages workflows
succeeded. GitOps commit `ff542ee8a14d2615233281cf6886ddc5ab8a59e9` changed
only `targetRevision`, from `0.1.21` to `0.1.22`.

```bash
git -C /home/aaron/Ops/docs diff --check -- manifests/sub2api-argocd.yaml
git -C /home/aaron/Ops/docs diff -- manifests/sub2api-argocd.yaml
git -C /home/aaron/Ops/docs add manifests/sub2api-argocd.yaml
git -C /home/aaron/Ops/docs commit -m "chore: upgrade sub2api"
git -C /home/aaron/Ops/docs push origin HEAD:main
```

<p> <b>3.reconcile</b> parent and child Applications </p>

```bash
argocd app get ops-docs --hard-refresh
argocd app sync ops-docs --revision main
argocd app wait ops-docs --sync --health --timeout 300

argocd app get sub2api --hard-refresh
argocd app sync sub2api
argocd app wait sub2api --sync --health --timeout 600
kubectl -n application rollout status deployment/sub2api --timeout=600s
kubectl -n application get endpointslice \
  -l kubernetes.io/service-name=sub2api -o wide
kubectl -n application get statefulset,pod,service,endpoints sub2api-redis
kubectl -n application exec deployment/sub2api -- wget -qO- http://127.0.0.1:8080/health
```

For that upgrade, ArgoCD adopted the Git commit at `2026-10-10T09:34:53Z`,
observed chart revision `0.1.21`, and reported `Synced/Healthy`; health became
`Healthy` at `09:37:54Z`. The rollout completed `1/1` with zero Pod restarts,
the Service endpoint was ready on port `8080`, and the internal `/health`
response was `{"status":"ok"}`. The dedicated Redis StatefulSet, Pod, and
endpoint were all ready `1/1`.

For the 2026-10-14 upgrade, parent `ops-docs` was `Synced/Healthy` at commit
`ff542ee8a14d2615233281cf6886ddc5ab8a59e9`, operation `Succeeded`. Child
`sub2api` target and observed chart were `0.1.22`, `Synced/Healthy`, operation
`Succeeded`. Deployment desired/updated/ready/available counts were
`1/1/1/1`, unavailable `0`; Pod `sub2api-c8d4cd46d-5lb4z` was Running/Ready
with 0 restarts and its live image ID matched the expected digest. The ready/
serving Service endpoint was `10.42.0.55:8080`; internal `/health` returned
HTTP 200 with `{"status":"ok"}`. Dedicated Redis StatefulSet and Pod were
1/1 ready. Redis had 2 historical restarts, the last terminating on
2026-10-07 with exit 255; there were no current Redis errors.

Non-fatal observations were one startup timeout fetching the remote model-price
hash, security allowlist warnings, and a historical readiness failure from
the replaced Pod. No migration failure was observed; no specific migration is
asserted.

The Deployment explicitly uses `maxUnavailable: 0` and `maxSurge: 1`.
Kubernetes adds the new Ready Pod to the EndpointSlice before terminating the
old Pod, and the Service selects only Ready endpoints. This protects new
requests during rollout, but it does not guarantee completion of requests that
are already attached to the terminating Pod. Long generations still require
the application to handle graceful termination and draining correctly.

For the verified 2026-10-17 upgrade, backup artifacts and checksums passed;
`pg_restore --list` returned 1,226 entries and the `/app/data` archive listing
contained 10 entries. The chart mirror PR #14 merged as
`b1668e30bc274ef7a7d5f72ac0ea8a1193b96984`; the anonymously pulled package
matched SHA-256 `f4095a555c294065e5c409568435a8d80f04fe5ba025e0672dc84c153302b690`.
The OCI manifest digest was
`sha256:416a1256412bbe72d9daf472a1a29e43f412552f1cc1d96471950317a038f8e9`; Chart
CI #48, Mirror consistency CI #39, Publish Sub2API chart #14, and Pages #115
succeeded. GitOps commit `7b7c409b58c8f4e93c5d167ef7920ba0ead3cc82` changed
only `targetRevision` from `0.1.22` to `0.1.23`.

The parent and child Applications observed the commit and completed
`Synced/Healthy`, operation `Succeeded`. Deployment desired/updated/ready/
available counts were `1/1/1/1`; Pod `sub2api-68ff596d85-58pkb` was Ready with
0 restarts and its image ID matched the expected Linux amd64 digest. The Service
had one ready/serving TCP `8080` endpoint and internal `/health` returned HTTP
200. Redis was 1/1 ready; master and headless endpoints were ready/serving.
One historical readiness warning on the replaced Pod and one unclassified
error-like line in the bounded log tail were observed. There was no current
rollout failure; no specific migration or migration success is asserted.

For the verified 2026-11-08 upgrade, chart mirror PR #16 merged as
`ec3138c2beb645cc8db11b4072a952b530f574cf`; GHCR Publish Sub2API chart and
Pages workflows succeeded. An independent anonymous Helm pull matched Git
package SHA-256
`d10eefce7d341261840a67486205791dd0b87c9f40bb7d2a1dd3e3d69eefd396`; the OCI
manifest digest was
`sha256:8e0154dcb9af076835444f2dba419d2ca06db71e58a5e3728ef9cd41bb69fb81`.
GitOps commit `4f15af66e6257beb6500347ee8ea2107bf379868` changed only
`targetRevision` from `0.1.24` to `0.1.25`. Parent `ops-docs` observed the
current main commit and was `Synced/Healthy`; child `sub2api` was
`Synced/Healthy`, operation `Succeeded`, on target and observed chart `0.1.25`.
Deployment was 1/1; Pod `sub2api-75894b5886-6hm86` was Ready with 0 restarts
and used Linux amd64 image
`ghcr.io/wei-shaw/sub2api@sha256:e5da8d1e51cd97fab4464cdfa4e54a1466ecb470ca5ce6d4e740ebeaeef714a0`.
The Service endpoint `10.42.0.76:8080` returned HTTP 200
`{"status":"ok"}` from internal `/health`; dedicated Redis was 1/1 Ready at
`10.42.0.16:6379`, and both application PVCs were Bound. No migration details
were verified and no rollback was required. Deployment rollback is a new Git
revert of `4f15af66e6257beb6500347ee8ea2107bf379868` to chart `0.1.24`;
database restoration requires an isolated restore and a deliberate reviewed
configuration switch. Do not use `kubectl rollout undo` as a database rollback.

For the verified 2026-11-11 rollout, ArgoCD was `Synced/Healthy` on chart
`0.1.26`; Deployment was 1/1 and Pod `sub2api-76bc4bd684-sth24` was Ready with
0 restarts and the expected image digest. Service endpoint
`10.42.0.111:8080` and internal and public `/health` returned
`{"status":"ok"}`. Dedicated Redis was 1/1 Ready at `10.42.0.16:6379`.
Release rollback is a Git revert of
`915e943088010bc50448aac8c8e9e71d8d21bd43`. Database rollback requires an
isolated restore followed by a deliberate configuration switch; no migration
details are asserted.

For the verified 2026-11-17 upgrade, the backup and validation details are in
[Backup & Restore](../backup/). Mirror PR #18 merged as
`7413411632d4e32d6a33d7bc52db579b03493134`; the chart package SHA-256 was
`59672be451e6152009801c4cccdb2aa20afe95446a41f894b38963b0c39e52a3`, and an
anonymous OCI pull returned manifest digest
`sha256:a93e2f41274e4cfaa659b1dd041dd0b8751b04778b5d1f5ff1e905783bcb7d06`.
Chart CI, mirror CI, publish, and Pages workflows succeeded; the Pages index
and catalog updated. GitOps commit
`5df6a6074f4486d0f216747320543586b4e2582f` changed only `targetRevision` from
`0.1.26` to `0.1.27`.

ArgoCD reported `Synced/Healthy` on observed chart `0.1.27`, with automated
sync `Succeeded`. Deployment was 1/1; Pod `sub2api-7895b77c-qtnhn` was Ready
with 0 restarts and the expected image digest. The ready Service endpoint was
`10.42.0.193:8080`; internal and public `/health` returned HTTP 200 with
`{"status":"ok"}`. Dedicated Redis was 1/1 Ready at `10.42.0.16:6379`, and
PVCs were Bound. No Warning events were found for the new Pod or Deployment;
rollout briefly waited for the old replica to terminate. Redis has two
historical restarts, unchanged. No migration details are asserted. Deployment
rollback is a new Git revert of
`5df6a6074f4486d0f216747320543586b4e2582f`; database rollback requires an
isolated restore and deliberate configuration switch.

For the verified 2026-11-18 upgrade, see [Backup & Restore](../backup/). Mirror
PR #19 merged as `13c68a083ef0139d02f36ca246ff7ddf9fda2209`; Chart CI and Mirror
CI passed, and publish workflow #44265593722 and Pages workflow #44265594131
succeeded. The anonymous chart pull manifest was
`sha256:5d8325234cd55647be4db03132a4d3ee58b45819fbe51eabb9dcc441bd53bb23`; its
package SHA-256 was
`d1c66a7aca80918b15034eb3d52ad89fe4b19fb50114fb333d1798b30863fbe1`. The public
index and catalog list chart `0.1.28` / application `0.2.23`. GitOps commit
`5dc7236f46c7a62b7474c56e5420b27091e8fb67` changed only
`manifests/sub2api-argocd.yaml`, updating `targetRevision` from `0.1.27` to
`0.1.28`.

ArgoCD parent and child were `Synced/Healthy`; the Sub2API operation succeeded.
Deployment was 1/1. Pod `sub2api-5c9457446-lxs5m` had 0 restarts and the expected
image digest. The Service had a ready endpoint; internal and public `/health`
returned HTTP 200 with `{"status":"ok"}`. Ingress and TLS were ready, the
dedicated Redis was 1/1 with a ready endpoint, PostgreSQL was Ready, and the
application and Redis PVCs were Bound. Replacement events were normal; Redis
had two historical restarts. No migration details are asserted. Release
rollback is a new Git revert of
`5dc7236f46c7a62b7474c56e5420b27091e8fb67`; database rollback requires an
isolated restore followed by a deliberate configuration switch.

For the verified 2026-11-21 upgrade, see [Backup & Restore](../backup/). Mirror
PR #20 merged. The chart package SHA-256 was
`b69628bb7050dc8f435a9228458ca17e88b44b4ee1a949aa342a9a1aedb3d413`; an
anonymous OCI pull and package checksum matched. Mirror CI, Sub2API chart CI,
publish workflow run `44849477770`, and Pages workflow run `44849477077`
succeeded. GitOps commit `423a4c4a5b2ec115b7934c9e3645956b778dd9ec` changed only
`targetRevision` from `0.1.28` to `0.1.29`.

ArgoCD reported `Synced/Healthy`, operation `Succeeded`. Deployment was 1/1;
Pod `sub2api-75dd49bfc7-ftk89` was Ready with 0 restarts on a Linux/amd64 node,
and its runtime image ID matched
`ghcr.io/wei-shaw/sub2api@sha256:329e1fb6b17e84bd8d28c7d1da61fc678a3b68c6a2f99180d65541fd774fc652`.
The ready Service endpoint was `10.42.0.240:8080`; internal and public
`/health` returned HTTP 200 with `{"status":"ok"}`. Dedicated Redis and shared
PostgreSQL were 1/1 Ready with ready endpoints. The Sub2API data, Redis, and
PostgreSQL PVCs (10Gi, 8Gi, and 8Gi) were Bound. No specific migration is
asserted. Deployment rollback is a new Git revert of
`423a4c4a5b2ec115b7934c9e3645956b778dd9ec`; because migrations are forward-only,
database recovery requires restoring into an isolated database and deliberately
switching configuration.

For the verified 2026-11-24 upgrade, see [Backup & Restore](../backup/). Official
Sub2API `v0.2.25` uses Linux amd64 image
`ghcr.io/wei-shaw/sub2api@sha256:a532a5f09005081338bd2d503a6f463aef941f3c382dbc8637163c7230c42146`.
Mirror PR #21 merged as `7dd06ee87f04159812693f2cb50e4441224135b7`. Candidate
chart and mirror consistency CI passed at head `0433ddad5e515abbee80559eaab592a4ce280f38`
(runs `45395651473` and `45395651445`). Publish Sub2API chart run
`45395933800` and Pages run `45395928993` succeeded. An anonymous Helm pull of
chart `0.1.30` returned OCI manifest digest
`sha256:7179980e0cad76cf76f8d56f6160f5d1fa6b5239eff29bdf42a3b1c96a83ec43`; its
package SHA-256 was
`7ba8e62a7c1f8b9630662ecae1add51a9f653f83f69faba3b62491c905ec54f4`, matching
the main index and package. The catalog and index list chart `0.1.30` / app
`0.2.25`. GitOps commit `015df28d461ba3758e907b5ec6ebf85641895859` changed
only `manifests/sub2api-argocd.yaml`, from `targetRevision` `0.1.29` to `0.1.30`.

ArgoCD reported `Synced/Healthy`, operation `Succeeded`; Deployment was 1/1.
Pod `sub2api-6b96465975-wsm8z` was Running/Ready with 0 restarts, on Linux
amd64, and both its image spec and image ID matched the pinned digest. The ready
Service endpoint was `10.42.0.249`; internal and public `/health` returned HTTP
200 with `{"status":"ok"}`. Dedicated Redis and shared PostgreSQL were Ready;
the Sub2API data (10Gi), Redis (8Gi), and PostgreSQL (8Gi) PVCs were Bound. No
specific migration is asserted. Deployment rollback is a new Git revert of
`015df28d461ba3758e907b5ec6ebf85641895859`. Migrations are forward-only;
database recovery requires an isolated restore followed by a deliberate
configuration switch.

For the verified 2026-11-28 upgrade, see [Backup & Restore](../backup/). The
official Sub2API `v0.2.26` Linux amd64 image is
`ghcr.io/wei-shaw/sub2api@sha256:4499efd416ae3b6345c71fbd85886473395baa2c6396cbd8af8705b6bb476a26`.
Mirror PR #22 merged as `f8ab0b2388b449c6b9bad29b5a8cbdd131c83061`; candidate
head `74077577dd3e056e10d6d8108bb63b7cdb75f77d` passed Sub2API chart CI run
`46132508595` and Mirror consistency CI run `46132508696`. Publish run
`46132590294` and Pages run `46132589995` succeeded. An anonymous OCI chart pull
returned manifest digest
`sha256:611dd601f77318f06d1f54af70ccbeddabd0f4b1e4874498c2677c791ec21fbd`; its
package SHA-256 `341628d2e744b71f0e0461161da481e8887b4b8b648649f7ef4aedf7d49b5361`
matched the main index and package. The index and catalog list chart `0.1.31` /
app `0.2.26`. GitOps commit `360efa3b7725606c09f93db6751201d3691e7b17`
changed only `targetRevision`, from `0.1.30` to `0.1.31`.

At `2026-11-28 10:10:25 UTC`, ArgoCD was `Synced/Healthy`, operation
`Succeeded`; Deployment was 1/1. Pod `sub2api-56b956cfcf-w5zng` was
Running/Ready with 0 restarts, and its image spec and runtime image ID matched
the expected digest on Linux/amd64. The ready Service endpoint was
`10.42.0.50:8080`; internal and public `/health` returned HTTP 200 with
`{"status":"ok"}`. Dedicated Redis was 1/1 ready with 2 historical restarts;
shared PostgreSQL was 1/1 ready with 1 historical restart. Sub2API data (10Gi),
Redis (8Gi), and PostgreSQL (8Gi) PVCs were Bound. No specific migration is
asserted. Deployment rollback is a new Git revert of
`360efa3b7725606c09f93db6751201d3691e7b17`; because migrations are forward-only,
database recovery requires an isolated restore followed by a deliberate
configuration switch.

<p> <b>4.verify</b> the public and authenticated model path </p>

```bash
curl -fsS https://token.72602.space/health
curl -fsS https://token.72602.space/api/v1/settings/public

set +x
read -rsp 'Sub2API API token: ' SUB2API_API_TOKEN; printf '\n'
curl -fsS \
  -H "Authorization: Bearer ${SUB2API_API_TOKEN}" \
  https://token.72602.space/v1/models

read -rp 'Model ID for smoke generation: ' MODEL_ID
curl -fsS https://token.72602.space/v1/chat/completions \
  -H "Authorization: Bearer ${SUB2API_API_TOKEN}" \
  --json "{\"model\":\"${MODEL_ID}\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply with OK.\"}],\"max_tokens\":8}"
unset SUB2API_API_TOKEN MODEL_ID
```
### Sub2API Helper

The current Helper image is
`ghcr.io/aaronyang0628/sub2api-helper:0.2.33` (source commit
`96e8d7bb323e0e7d652c9b6a63cb35687cf1cbb4`, GitOps commit
`46514b0808504fdb54c7a47eeb5eef288fe8c24c`). Its verified OCI index digest is
`sha256:f774e82d98ec9a7606cb4516a2d1803aee9d33139ae5cf1f01c90f4166ec9aaa`;
the Linux amd64 child manifest is
`sha256:b58ed79dde05503e2176d1f21efa6351ec5c814c6ba66db4ca72f31cde776f9c`.
The Sub2API chart and application are currently `0.1.39` and `0.2.34`.

The v0.2.33 release notes warn that authorized users can see complete existing
and new ledger remarks when the cashbook is placed in the user-facing menu, and
that monthly shared-cost allocations appear in group pricing statistics. The
production menu placement and existing remarks were not inspected during this
rollout; review them before exposing the cashbook to users.

Check browser injection and public settings with their expected `Accept`
headers. The HTML root has exactly two literal
`data-sub2api-helper-native` markers; JSON public settings has zero:

```bash
curl -fsS -H 'Accept: text/html' \
  https://token.72602.space/ | grep -o 'data-sub2api-helper-native' | wc -l
curl -fsS -H 'Accept: application/json' \
  https://token.72602.space/api/v1/settings/public \
  | grep -o 'data-sub2api-helper-native' | wc -l
```

Production route owners are `/` → `sub2api-web:80`, all 39 explicit
non-root API/model paths → `sub2api:8080`, and `/_helper` →
`sub2api-helper:8080`.

#### Historical preflight and configuration

This preflight records the initial Helper rollout and its then-current Sub2API
chart. It is historical; consult [Current Release](#current-release) for the
current chart and application image. The Helper remains managed through the
`argocd/ops-docs` Git parent; there is no standalone Helm release.
The pre-change Argo history ID was `44`, and the pre-change Git revision was
`7bd71cf2599f47e68d1fbef15b9bc231d28386c2`.

The initial Helper rollout used image
`ghcr.io/aaronyang0628/sub2api-helper:sha-519d705ad39852288d7ff43447244235cab900ed`.
An anonymous pull verified index digest
`sha256:1ba0c5054a36f833d357e69ccf64993ccbb14961c81e1eceb4d3b10f09959657`.
Git commit `e28622a` adds its Service and single-replica `Recreate` Deployment to
`manifests/sub2api-argocd.yaml` `extraDeploy`; it disables the native UI and
legacy mode. It does not change the 12 existing rendered objects. The Helper
uses upstream `http://sub2api.application.svc.cluster.local:8080` and an
independent `application/sub2api-helper-data` 1Gi `RWO` PVC on `local-path`.
Keep operator credentials and rules in their designated runtime configuration.

At the 2026-12-02 Sub2API upgrade, the Helper was on GitOps `884fc5e`, using image
`ghcr.io/aaronyang0628/sub2api-helper:sha-28f51505785ff19421490857c3d7ae04a1eef319`.
It remained on Pod UID
`e8709156-d107-4890-abfa-029af20159c1` with runtime digest
`sha256:bb592bd096b85987bc68c5c6a654b39ec03f205099f8e7ec1badb293b2dc4ee8`.

At this historical preflight, the Helper image was
`ghcr.io/aaronyang0628/sub2api-helper:sha-dd24eaa41e51189e5ce10fc5e78f2349fcd9ca5e`
(GitOps commit `de1ccca74c4d84e7b5a0b563ccc06dd55ae1caa0`).

#### Historical Helper deployment: 2026-12-03 02:05Z

GitOps commit `99149fd4ebda052b712ebda3768486dafde9e3ac` changed only the
Helper Deployment image to
`ghcr.io/aaronyang0628/sub2api-helper:sha-13bac613b575fcb4c19bd91dbfeadb0ad6683117`.
CI run `47005378333` passed; the verified OCI runtime index digest is
`sha256:b480e7f55857cf753c7bd803c5b3f89dbd71692dfea69f95ffd4ab6762344177`.
Before deployment, the protected backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261203T020048Z/helper-data.tar`
(mode `600`) was verified; its SHA-256 is
`db4139748f4ba91d072b82ac61e55bb28f993c2380385795931f0dc8333f855e`.
SQLite integrity, `SHA256SUMS`, and startup of the old image against a copy of
the backup all passed.

Both ArgoCD Applications were `Synced/Healthy` with child chart `0.1.32`. The
new Helper Pod was Ready 1/1 with 0 restarts; its original PVC remained Bound
and Service endpoint was `10.42.0.79:8080`. Setup and operations JS/CSS
returned HTTP 200, unauthenticated operations API returned 401, and health
reported Helper version `0.2.24`. During the `Recreate` interval, four Helper
samples returned 503 from `02:05:43Z` to `02:05:52Z`, then returned 200. The
main Sub2API Pod UID remained
`ff3066c2-34e1-439b-9b9e-5b028212caa3`; all 33 public health samples from Git
push returned 200.

The new image adds four cashbook tables. For rollback, follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/13bac613b575fcb4c19bd91dbfeadb0ad6683117/docs/deployment.md#升级与回滚):
preserve the new data, restore a copy of the verified pre-upgrade data, and
pair that copy with the old image. Never start the old image against migrated
data. Revert the Helper GitOps commit only as part of this matched image and
data recovery path.

#### Verified Helper deployment: 2026-12-03 11:28Z

Official Helper `v0.2.27` was released at `11:02:54Z` from source
`99d9d0eedc5e1796c7e54116c9fe4fc7b52aab6e`; CI `47090959550` and publish
`47091719626` succeeded. GitOps commit
`131f702abe18df24f4eb2f9c98c7b9427e63d7f0`, pushed at `11:28:31Z`, changed
only the Helper image to
`ghcr.io/aaronyang0628/sub2api-helper:v0.2.27@sha256:057bc5b11a7f749ddf3931ebef18d161c08cbf2f7959a9ddf9e8f1cb3d0455d3`.
The integrity-checked pre-upgrade SQLite snapshot and matching key archive is
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261203T112650Z.tar`
(mode `600`, 2,478,080 bytes; SHA-256
`9fba98fb21bb6625853b46bbc097ac4a410fe8815fa302352a96e57bd7863390`).

Both ArgoCD Applications were `Synced/Healthy` with child chart `0.1.32`.
Helper Pod `sub2api-helper-78fb6b484c-krxws` was Ready 1/1 with 0 restarts;
the original PVC remained Bound and endpoint `10.42.0.82:8080` was ready.
Internal and public health reported `ok`, version `0.2.27`; setup and
`bill-import.js` returned HTTP 200 and the asset checksum matched official
source. The cashbook has three new currency columns and `pricing_cost_ids`.
During `Recreate`, public probes returned one 502 and four 503 responses
between `11:30:36Z` and `11:30:48Z`; health returned 200 at `11:30:51Z`.
Main Sub2API remained on Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3`; all 62 post-push health samples
returned 200.

For rollback, preserve the new Helper data and pair the old image only with a
copy of the matching pre-upgrade data archive above. Never start the old image
against migrated data; revert the Helper GitOps commit only as part of that
matched recovery.

#### Historical Helper deployment: 2026-12-04

CI run `47330891080` succeeded. GitOps commit
`d514c9157a384a6118088c0fdf7cffce6f1bcea2`, pushed at `12:23:06Z`, changed
only the Helper image to
`ghcr.io/aaronyang0628/sub2api-helper:sha-276c77d8827e7b4e86ccf95e319046ee467ee619`;
the live OCI index digest was
`sha256:aaffca428b331aad2d40028a0413607ab4362c4efe02b0103e0d610fd2fc69f8`.
The pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261204T122013Z.tar`
was 3,901,440 bytes, mode `600`, SHA-256
`593a69da694657657d59cef57eeb465751e5fa0e45f7f76f30fb980ec4259713`;
SQLite integrity passed and the matching key was archived.

Both ArgoCD Applications were `Synced/Healthy` on the GitOps commit and chart
`0.1.32`. Pod `sub2api-helper-68ff494586-7zvbj` was Ready 1/1 with 0 restarts;
the original PVC remained Bound and Service endpoint `10.42.0.84:8080` was
ready. Internal and public health returned HTTP 200 with embedded version
`0.2.27`; setup and `cost-schedule.js` returned 200 with the expected asset
hash, and unauthenticated categories admin GET returned 401. SQLite tables
`cost_plans`, `cost_periods`, and `expense_categories` were present. During
`Recreate`, four public samples returned 503 from `12:25:03Z` to `12:25:12Z`,
then returned 200. Main Sub2API remained on Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3`; all 69 post-push health samples through
`12:26:30Z` returned HTTP 200.

For rollback, pair the old image only with a copy of the matching pre-upgrade
data archive above. Never start the old image against migrated data; revert the
Helper GitOps commit only as part of that matched recovery.

#### Verified Helper deployment: 2026-12-05

CI run `47512516524` passed; the verified OCI runtime index digest is
`sha256:1fab79456aa2e22255375740f834aca08b7d100cc2b45f848b8280f27444e178f`.
GitOps commit `50e2b9a31e98629ce0c9e455df67d9c5da15242f`, pushed at
`11:32:56Z`, changed only the Helper Deployment image in the rendered diff.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261205T113141Z.tar`
was 5,089,280 bytes, mode `600`, SHA-256
`54241018d9b2e7d02b55686ad5b182c6b794218aaf670f86f3d292fe33dc89bf`;
it contains the matching key and passed SQLite integrity validation. All six
gallery operations succeeded against both the archive and deployed database.

Parent and child ArgoCD Applications were `Synced/Healthy`, with child chart
`0.1.32`. Helper Pod `sub2api-helper-7d7d98c575-bmcfk` was Ready 1/1 with
0 restarts; the original PVC remained Bound and Service endpoint
`10.42.0.86:8080` was ready. Setup, health, `cost-schedule.js`, and
`operations-view.js` returned HTTP 200 with expected asset hashes;
unauthenticated portal operations and categories API returned 401. Health
reported `0.2.27`; SQLite columns `cost_plans.billing_month` and
`cashbook_entries.subscription_platform` were present. Four public Helper
probes returned 503 from `11:34:31Z` through `11:34:40Z` during `Recreate`,
then returned 200. Main Sub2API remained on Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3`; all 55 post-push health probes returned
HTTP 200.

For rollback, pair the old image only with a copy of the matching pre-upgrade
data archive above. Never start the old image against migrated data; revert the
Helper GitOps commit only as part of that matched recovery.

#### Verified Helper deployment: 2026-12-05 13:35Z

GitOps commit `e94491b28eed0f050520b174f4ed3015b156d976` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-f0baa7a9e52afa3ec775508f0fb894cc63dbfc4e`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-511a5a110cd4e14917db915497a1e74f9f3e245d`.
CI Test and build run `47523529123` and publish run `47524039232` succeeded.
The verified OCI index digest is
`sha256:871bddbe35ec73821ba9199b5e9027a7ccebb6ad7236608e7b7b48545f4fd945`,
with amd64 manifest
`sha256:5620c1227320633071f0bbb151446464563e102812e062cd0488b27a465a56fe`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261205T133323Z.tar`
was mode `600`, 5,222,400 bytes, SHA-256
`096cd7aa342b3ee134904a30564ef82b57dc352e670acd5a411fed9842139934`.
SQLite integrity passed and the archive includes the matching key. The gallery
round finished before the snapshot, which recorded all six items as successful.

ArgoCD `ops-docs` and `sub2api` both reached `Synced/Healthy` on the deployment
commit and chart `0.1.32`, respectively. Helper Pod
`sub2api-helper-64655d446d-4hbtm` was Ready 1/1 with zero restarts and ran the
verified OCI index digest. Its existing PVC was Bound and Service endpoint
`10.42.0.88:8080` was ready. Main Sub2API continued serving from Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3`.

At `13:35:06Z`, public `/health`, `/_helper/healthz`, and `/_helper/setup`
returned HTTP 200 and health reported Helper version `0.2.27`. Unauthenticated
portal models and admin analytics models returned 401. `price-detail.js`,
`price-detail.css`, and `subscription-platform.js` matched their source SHA-256.
The rollout monitor recorded one Helper health 503 at `13:35:01Z`. The next
sample at `13:35:04Z` returned 200. All 29 main `/health` samples through
`13:35:25Z` returned 200.

For configuration rollback, create a Git revert of
`e94491b28eed0f050520b174f4ed3015b156d976`. For data recovery, preserve the
new Helper data, restore a copy of the matching pre-upgrade archive above, and
run the old image only against that restored copy. Never start the old image
against migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/511a5a110cd4e14917db915497a1e74f9f3e245d/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-06 02:24Z

GitOps commit `b9ca94a79da1dfbd40a1634bf145c9a4ba907cf8`, pushed at
approximately `02:21:42Z`, changed only the Helper image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-511a5a110cd4e14917db915497a1e74f9f3e245d`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-33541830fd6090aea2f49c50f18f062875c3f3b7`.
Source CI Test and build run `47596091719` and aligned release publish run
`47596581743` succeeded. The verified OCI index digest is
`sha256:da7ed8bbad4f356316861f1b899401dacbf6f5f1f9afb011fdb183876becec94`,
with amd64 manifest
`sha256:f49cee983418a2f62f2e17f509ff1841d9fd2ba1d52c6b2d37220b7c1b401dc6`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261206T021914Z.tar`
was mode `600`, 5,877,760 bytes, SHA-256
`538a1e7a2ca5b55e8dd7f0e01d7bd2edbff4f795c343b06b33af0834c28c4f1c`.
The archive includes the SQLite snapshot and matching key. SQLite integrity
passed. The backup and final pre-push check found no running gallery runs,
rounds, or benchmarks.

By `02:24:33Z`, ArgoCD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.32`, respectively. Helper Pod
`sub2api-helper-775fd769cd-nkqlz` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC was Bound, Service endpoint
`10.42.0.90:8080` returned HTTP 200, and SQLite `quick_check` returned `ok`.
Main Sub2API continued serving from Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3` and its dedicated Redis was Ready 1/1.

At `02:24:23Z`, public `/health`, `/_helper/healthz`, and `/_helper/setup`
returned HTTP 200. Helper health reported version `0.2.27`. The native JS and
CSS, operations JS, and operations icon matched their source SHA-256 hashes.
Unauthenticated operations, pricing, and the two new key-guide GET routes
returned 401. During `Recreate`, one Helper health probe timed out and three
returned 503. Helper health returned 200 at `02:24:18Z`. All 55 main
`/health` probes after the push through `02:24:27Z` returned 200.

For configuration rollback, create a Git revert of
`b9ca94a79da1dfbd40a1634bf145c9a4ba907cf8`. For actual data recovery, preserve
the current Helper data and pair the previous image only with a restored copy
of the verified pre-upgrade archive above. Follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/33541830fd6090aea2f49c50f18f062875c3f3b7/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-06 11:15Z

GitOps commit `de1ccca74c4d84e7b5a0b563ccc06dd55ae1caa0` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-33541830fd6090aea2f49c50f18f062875c3f3b7`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-dd24eaa41e51189e5ce10fc5e78f2349fcd9ca5e`.
Test and build run `47627796280` and aligned release run `47628377492` succeeded.
The verified OCI index digest is
`sha256:5228bd1a91f9f590bb32bad86ecc62e4dcb5f5115a1279e19faa3e063e53f558`,
with amd64 manifest
`sha256:bdcaa73aa2636679d4e620d22de73a17f9229974da2bff21130cd7a3de683de8`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261206T110947Z.tar`
was mode `600`, 6,256,640 bytes, SHA-256
`6359b8bb260cdda75a1bd361d6074fe9b727f52067fabc2d6b3325001ef4c821`.
The archive includes the SQLite snapshot and matching key. SQLite
`integrity_check` passed. The snapshot and final pre-push check found no
running gallery runs, rounds, or benchmarks.

By `11:15:37Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.32`, respectively. Helper Pod
`sub2api-helper-69c6858f57-dpz6n` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC was Bound, Service endpoint
`10.42.0.92:8080` returned HTTP 200, and SQLite `quick_check` returned `ok`.
Main Sub2API served from Pod UID `ff3066c2-34e1-439b-9b9e-5b028212caa3` and
its dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200
after the rollout. Helper health reported version `0.2.27`. The native JS
bundle including the Key guide, native CSS, `price-detail.js`, and `feature.js`
matched SHA-256 hashes derived from source. Unauthenticated Key guide and
portal model endpoints returned 401. One Helper health sample timed out at
`11:15:00Z`, and the next recorded sample returned 200 at `11:15:08Z`.
All 70 main `/health` samples through `11:15:28Z` returned 200.

For configuration rollback, create a Git revert of
`de1ccca74c4d84e7b5a0b563ccc06dd55ae1caa0`. For data recovery, preserve the
current Helper data and pair the previous image only with a restored copy of the
verified pre-upgrade archive above. Follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/dd24eaa41e51189e5ce10fc5e78f2349fcd9ca5e/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-08

The requested image
`ghcr.io/aaronyang0628/sub2api-helper:sha-ea2b86ff7f3566750a1c5751b6e5f6bce5fc296e`
passed CI Test/build and Publish run `47992897088`; release checks passed in
run `47993759058`. Its GHCR OCI index digest is
`sha256:219eb7461ba7a7faf6240b700729b9676aedd645ff1b10fa8e5ce8628cef7d08`;
the Linux amd64 child manifest is
`sha256:3d1d2525144e2b24227d9a2f90398b3c572e4afa5a8c17ca0cead87a6bf974de`.
GitOps commit `e53f961ec8c9ad307988b92ea5271f64e9bf6c1c` changed only the
Helper `image:` in `manifests/sub2api-argocd.yaml`.

The protected pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261208T054859Z.tar`
was 8,519,680 bytes, mode `600`, SHA-256
`93177f70894b0e8ea35a30a326b5642d9eee7e30d99a4b735d1da33226e71f94`. It
contains a non-empty SQLite online snapshot `helper.db` and matching
`helper.db.key`; SQLite integrity check returned `ok`. The key content was not
output. Before the snapshot and at the final pre-push check there were no
running gallery jobs, unfinished runs or rounds, or active benchmarks.

`ops-docs` and child `argocd/sub2api` observed the GitOps commit and were
`Synced/Healthy`, operation `Succeeded`; the child chart was `0.1.33`. The
Helper `Recreate` rollout completed 1/1 Ready with 0 restarts. Its existing PVC
remained Bound and mounted with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; the ready Service endpoint was
`10.42.0.115:8080`. The migrated schema has `gallery_jobs.requires_test` with
default `0` and table `gallery_test_passes`. Internal and public Helper health
returned HTTP 200, status `ok`, version `0.2.27`. Public `/` with
`Accept: text/html` returned HTTP 200 with exactly two
`data-sub2api-helper-native` markers; JSON public settings returned HTTP 200
with zero markers. Main Sub2API `/health` returned HTTP 200; unauthenticated
`/v1/models` returned HTTP 401. Ingress route owners were unchanged.

Kubernetes recorded two readiness connection-refused warnings while the new
Helper Pod started at `2026-12-08T06:15:11Z`; the rollout later succeeded. No
public downtime duration was captured. To roll back configuration, revert
`e53f961ec8c9ad307988b92ea5271f64e9bf6c1c`. Preserve the migrated current PVC;
restore this backup into a separate copy for old-image recovery. Never run the
old image against migrated data and never delete the existing PVC.

#### Verified Helper deployment: 2026-12-09

Source commit `a48b1c4326309e226d6f63fc1fb424425f525ca8` adds enabled-schedule
status cues for accounts and optional per-gallery-config maximum output tokens.
Existing configurations retain an effective `8192`; blank values in new
configurations send no explicit output budget. The diff adds no SQLite DDL.
Test, build, publish, release, and Pages checks succeeded. GitOps commit
`1c649355c200f95a35cb3704d73fd0096425349e` changed only the Helper image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-ea2b86ff7f3566750a1c5751b6e5f6bce5fc296e`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-a48b1c4326309e226d6f63fc1fb424425f525ca8`.
The new OCI index digest is
`sha256:a0c464bbac83fbdef489ca149fc8a7e3f263279a4f007e0d390a69e8897aa659`;
its Linux amd64 child manifest is
`sha256:c1d5875154d18264ca8c53b66ad261ec4e4581946dee3597bb194faa312818a2`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261209T073056Z.tar`
was 9,052,160 bytes, mode `600`, SHA-256
`f1a6020ff3f3f4991db1350acce90e97abe3827a4fb179c350c9f31d6ae20c93`.
SQLite online backup integrity returned `ok`, and the matching `helper.db.key`
was present. Before the snapshot and final pre-push check there were no running
jobs, unfinished runs or rounds, or active benchmarks.

`ops-docs` observed the GitOps commit as `Synced/Healthy`, operation
`Succeeded` at `08:02:38Z`; child `sub2api` was `Synced/Healthy` on chart
`0.1.33`, operation `Succeeded`. The Helper Deployment was 1/1 available; its
Pod was Ready with 0 restarts. PVC `application/sub2api-helper-data` remained
Bound and mounted at `/data` with the same UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; the ready endpoint was
`10.42.0.118`. Internal and public `/_helper/healthz` returned HTTP 200,
`ok`, version `0.2.27`. Public HTML root had exactly two Helper markers,
public settings JSON had zero; `/api/v1/settings/public` and `/health` returned
HTTP 200, unauthenticated `/v1/models` returned 401, and the new
`/_helper/static/gallery-admin.js` returned HTTP 200 with the budget UI.
The post-rollout aggregate scan found no gallery-related error or failure lines
since `08:00:37Z`.

During `Recreate`, there was no Ready Helper replica from `08:00:16Z` to
`08:00:37Z` (about 21 seconds), including one startup readiness
connection-refused event at `08:00:36Z`; public downtime duration was not
measured. For rollback, retain the current migrated PVC and restore the
pre-upgrade archive to a separate copy for old-image recovery. Never delete the
PVC or run the old image against data that may have changed under the new image.

#### Verified Helper deployment: 2026-12-09 15:29Z

GitOps commit `53df97567b324a4c783e54743f79c276315a60c0` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-a48b1c4326309e226d6f63fc1fb424425f525ca8`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-182b85ab60c83ab64e3045baa9582b8b90702ff6`.
Test and build run `48295849348` and aligned release run `48296897960` succeeded.
The verified OCI index digest is
`sha256:f1797021367e349da82f662d4c322e341622b225da5458b6234348ac74c0de73`,
with amd64 manifest
`sha256:91918b1d669ee720275c066947966c3c41861075a6e0136334113e8b651a73dd`.
The rebuild adds audit-log pagination and admin discounted expense amounts
without a schema change; the Sub2API chart remains `0.1.33`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261209T152722Z.tar`
was mode `600`, 9,809,920 bytes, SHA-256
`15fb98e41843b9d7f846ef7004c8b2241befea54feaae893e7e0d3379d9330f9`.
SQLite integrity passed and the matching key is included. Running counts were
zero after the initial active gallery batch finished.

By `15:31:48Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.33`, respectively. Helper Pod
`sub2api-helper-57f4ffc9df-652dx` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.121:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
Main Sub2API served from Pod UID `d26f5a54-486f-404d-9fc1-658fcf655161`, and its
dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`15:31:06Z`, with Helper version `0.2.27`. The native bundle, native CSS,
`app.js`, and `operations-view.js` matched SHA-256 hashes derived from source.
Unauthenticated portal, admin, and Key guide routes returned 401. During
`Recreate`, the old replica scaled to zero at `15:30:54Z` and the new Pod was
Ready when Argo CD reported `sub2api` healthy at `15:31:07Z`.

For configuration rollback, create a Git revert of
`53df97567b324a4c783e54743f79c276315a60c0`. For data recovery, preserve the
current Helper data and pair the previous image only with a restored copy of the
verified pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/182b85ab60c83ab64e3045baa9582b8b90702ff6/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-10 06:07Z

GitOps commit `1fc40ae795647dcdd9a5e5b28320c9ce9edae00a` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-182b85ab60c83ab64e3045baa9582b8b90702ff6`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-fc20716c2320c87fd37543ffb083d05534e041d2`.
Test and build run `48482237203` and aligned release run `48483139000` succeeded.
The verified OCI index digest is
`sha256:16a8a1f6faa541af06496d0c0d4421e7371d7190cbc07b3f13b93a3becff9ed2`,
with amd64 manifest
`sha256:8dd70a0e6e14a68aeacf652e91d02ef46b5b3ba854e5e6ecb7c1c35cfc8be5e8`.
The Sub2API chart remains `0.1.33`.

This build adds mail history and per-user mail marks through forward-only
`CREATE TABLE IF NOT EXISTS` migrations for `mail_history` and
`mail_user_marks`, plus model supplement provenance in the catalog footnote.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261210T060534Z.tar`
was mode `600`, 11,161,600 bytes, SHA-256
`68c954eeddf1e05e0d452265611ffba0f0ad0d44950f0c774d7340907d9921ee`.
SQLite integrity passed, the matching key is included, and running counts were
zero.

By `06:11:58Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.33`, respectively. Helper Pod
`sub2api-helper-5b7f68bd87-82lcw` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.132:8080` returned HTTP 200 with SQLite `quick_check` `ok`;
the `mail_history` and `mail_user_marks` tables were present. Main Sub2API
served from Pod UID `d26f5a54-486f-404d-9fc1-658fcf655161`, and its dedicated
Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`06:10:55Z`, with Helper version `0.2.27`. The native bundle, native CSS,
`app.js`, and `operations-view.js` matched SHA-256 hashes derived from source,
and unauthenticated portal, admin, and Key guide routes returned 401. During
`Recreate`, four Helper health samples returned 503 from `06:10:47Z` through
`06:10:56Z` and recovered at `06:10:59Z`. All 80 main `/health` samples through
`06:11:32Z` returned 200.

For configuration rollback, create a Git revert of
`1fc40ae795647dcdd9a5e5b28320c9ce9edae00a`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/fc20716c2320c87fd37543ffb083d05534e041d2/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-10 08:25Z

Source `2b3298d1e0087fffae8312963021700b4a91f816` passed Test and build run
`48501819581` and aligned release run `48502902031`. GitOps commit
`8a4332592504ae524c6967e35186486e128be28d` changed only the Helper image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-fc20716c2320c87fd37543ffb083d05534e041d2`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-2b3298d1e0087fffae8312963021700b4a91f816`.
The verified OCI index digest is
`sha256:840194fa3605af335826dcd2d380b6cc5e239d53905759531bfe8ae01ebec230`,
with amd64 manifest
`sha256:3304a2fe1f9b0c72bc44ad8fc998f5e35734bf2c299734a0d89fb70d81fd11f3`.

This build retires the subscription multiplier automation rule and hides
subscription group lineups. Existing multiplier rows remain inert in the
database; there is no schema change. The Sub2API chart remains `0.1.33`.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261210T082330Z.tar`
was mode `600`, 11,182,080 bytes, SHA-256
`045eafca7f7050c7efcef2804ab6c27dd78e13ddd948717692a34145c35b216f`.
SQLite integrity passed, the matching key is included, and running counts were
zero.

By `08:27:38Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.33`, respectively. Helper Pod
`sub2api-helper-5b7d99bf4c-z45h8` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.134:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
Main Sub2API served from Pod UID `d26f5a54-486f-404d-9fc1-658fcf655161`, and its
dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`08:27:04Z`, with Helper version `0.2.27`. `app.js`, the subscription platform
script, the native bundle, and both new subscription icons matched SHA-256
hashes derived from source. Unauthenticated portal, admin, and Key guide routes
returned 401. During `Recreate`, one Helper health sample returned 503 at
`08:27:01Z` and recovered by `08:27:04Z`. All 46 main `/health` samples through
`08:27:37Z` returned 200.

For configuration rollback, create a Git revert of
`8a4332592504ae524c6967e35186486e128be28d`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/2b3298d1e0087fffae8312963021700b4a91f816/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-11 03:57Z

GitOps commit `f5714706f40de637ce91eb882666dee4f89aa49d` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-2b3298d1e0087fffae8312963021700b4a91f816`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-03b15a38dad0ace23e38f24a10a302a5f4aadfbf`.
CI Test and build run `48706405257` and aligned release run `48707300861`
succeeded. The verified OCI index digest is
`sha256:94c06bd566d0f3e9d1b727ba70aecda6d23dfa655fd670d1ce70adec8e894c90`,
with amd64 manifest
`sha256:06992f42f6d21f2391cc0b5305bbd743c076c4c19eaac504c40f014e12f5fbbc`.
The Sub2API chart remains `0.1.33`.

This build adds a clear-marks action for users shown as reminded. The
forward-only `CREATE TABLE IF NOT EXISTS` migration creates
`mail_user_clears`; clearing deletes that user's `mail_user_marks` rows.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261211T035546Z.tar`
was mode `600`, 11,182,080 bytes, SHA-256
`c6ccc1bf4c92a09cb4b42212689d23633790c5bc00e703f20f5fb6b8c2881770`.
SQLite integrity passed and the matching key is included. A 12-item gallery
round finished successfully at `03:54:54Z` before the snapshot; the consistent
read then showed zero running jobs.

By `04:00:50Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.33`, respectively. Helper Pod
`sub2api-helper-67b7898846-mwncg` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.136:8080` returned HTTP 200 with SQLite `quick_check` `ok`;
the mail history, marks, and clears tables were present. Main Sub2API served
from Pod UID `d26f5a54-486f-404d-9fc1-658fcf655161`, and its dedicated Redis was
Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`04:00:23Z`, with Helper version `0.2.27`. `app.js`, the native bundle, native
CSS, and `style.css` matched SHA-256 hashes derived from source, and
unauthenticated portal, admin, and Key guide routes returned 401. During
`Recreate`, four Helper health samples returned 503 from `04:00:13Z` through
`04:00:22Z` and recovered at `04:00:25Z`. All 67 main `/health` samples through
`04:00:55Z` returned 200.

For configuration rollback, create a Git revert of
`f5714706f40de637ce91eb882666dee4f89aa49d`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/03b15a38dad0ace23e38f24a10a302a5f4aadfbf/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-11 07:05Z

GitOps commit `6f9976caa12df8eb3391d9a7ad6eae0a73caefec` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-03b15a38dad0ace23e38f24a10a302a5f4aadfbf`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-c900a55903df932ea05076a32be7eb1d533adb12`.
CI Test and build run `48729672575` and aligned release run `48730640258`
succeeded. The verified OCI index digest is
`sha256:c176d7a25a759d7bf6b53f821be53394be51a8dcd3e74022e0ac8fea8d30e275`,
with amd64 manifest
`sha256:8877c497804886947b1f490b0829dcb74c8399cd6c866f3e217926c7f842638b`.
The Sub2API chart remains `0.1.33`.

This build tints user rows for manual template mail and adds a tint rule for
balances below usage. The forward-only `CREATE TABLE IF NOT EXISTS` migration
creates `mail_user_tones`. The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261211T070313Z.tar`
was mode `600`, 11,182,080 bytes, SHA-256
`9c1493f4e3b145ffd6a8e1c8fa9c8a1d381147a8b8ba24d485a7b504eb7fba43`.
SQLite integrity passed, the matching key is included, and running counts were
zero.

By `07:08:16Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.33`, respectively. Helper Pod
`sub2api-helper-5568c5d5d8-mt8z9` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.138:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
The `mail_history`, `mail_user_marks`, `mail_user_clears`, and `mail_user_tones`
tables were present. Main Sub2API served from Pod UID
`d26f5a54-486f-404d-9fc1-658fcf655161`, and its dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`07:07:01Z`, with Helper version `0.2.27`. `app.js`, the native bundle, native
CSS, and `style.css` matched SHA-256 hashes derived from source, and
unauthenticated portal, admin, and Key guide routes returned 401. During
`Recreate`, Helper health returned one 502 and one 503 at `07:06:54Z` and
`07:06:57Z`, then recovered at `07:07:00Z`. All 43 main `/health` samples
through `07:07:30Z` returned 200.

For configuration rollback, create a Git revert of
`6f9976caa12df8eb3391d9a7ad6eae0a73caefec`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/c900a55903df932ea05076a32be7eb1d533adb12/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-15 09:02Z

GitOps commit `f5e359bee28a236ea295836d9e5503c39b99a335` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-c900a55903df932ea05076a32be7eb1d533adb12`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-945439e9b725ea201eb138f03504ac0c3b85c536`.
CI Test and build run `49500053682` and aligned release run `49501536023`
succeeded. The verified OCI index digest is
`sha256:71f7845f49610b211c42c4df74fab133637ff1b47215f8c7f38ed2545657111b`,
with amd64 manifest
`sha256:c75df414a037ef895ba3cb9fb5cc742c3e0a4cc7831e39fd677f86801601270a`.
The Sub2API chart is `0.1.34`; Sub2API `0.2.29` is already running, and this
Helper build reports version `0.2.29`.

This build adds compatibility for portal reads in older embedded browsers,
illustrated onboarding and key guides with on-demand artwork, on-demand portal
artwork, and model catalog speed-ups. Forward-only migrations add
`gallery_runs.body_bytes` and the `guide_images` table.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261215T090000Z.tar`
was mode `600`, 11,182,080 bytes, SHA-256
`29f90fc325be4b8f83e9854e3b901ba7ea33ec64104e39b3bc6a10f3f22a5877`.
SQLite integrity passed, and the matching key is included. Running counts were
zero.

By `09:04:22Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.34`, respectively. Helper Pod
`sub2api-helper-d5f88896d-ng9br` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.143:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
The `guide_images` table and the `gallery_runs.body_bytes` column were present;
the mail history, marks, clears, and tones tables remained intact. Main Sub2API
served from Pod UID `ab551367-6407-469a-8b13-7dc2c8258817`, and its dedicated
Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`09:04:03Z`, with Helper version `0.2.29`. `app.js`, `onboarding.js`,
`onboarding.css`, `guide-steps.js`, `public-guide.js`, and the native JS/CSS
bundles matched SHA-256 hashes derived from source. Unauthenticated portal,
admin, and Key guide routes returned 401. During `Recreate`, three Helper
health samples returned 503 from `09:03:13Z` through `09:03:19Z` and recovered
at `09:03:22Z`. All 30 main `/health` samples through `09:04:04Z` returned 200.

For configuration rollback, create a Git revert of
`f5e359bee28a236ea295836d9e5503c39b99a335`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/945439e9b725ea201eb138f03504ac0c3b85c536/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-16 08:34Z

GitOps commit `9315143cc18a809ae93a5a3fe12084ef9829452b` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-945439e9b725ea201eb138f03504ac0c3b85c536`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-e174eafebfe2454c0fd4a9f37fa51a113d53e0ea`.
CI Test and build run `49748515633` and aligned release run `49749823213`
succeeded. The verified OCI index digest is
`sha256:02b8fa74dcef282a34073c1cd2cca39fc273897dc79f804519e9a5dba349ef43`,
with amd64 manifest
`sha256:3dfa734bf86908ce62166d8795ec4bc448ea4d58ba34e2027a4a954fd65396db`.
The Sub2API chart remains `0.1.34`; Helper version is `0.2.29`.

This build caches and compresses Helper static assets for faster page loads,
shows a loading spinner on each Helper page from first paint, and lets
administrators add or delete chapters in the `使用前必读` handbook. There is no
schema change.
The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261216T083404Z.tar`
was mode `600`, 11,182,080 bytes, SHA-256
`32d4f2615049b3a89784b3c7f971197e9816debd194ebc34214f0d6b0fff00d2`.
SQLite integrity passed, and the matching key is included. Running counts were
zero. The active gallery round observed earlier had completed by snapshot time;
the deployment did not wait further once the consistent read confirmed zero
running jobs.

By `08:38:10Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.34`, respectively. Helper Pod
`sub2api-helper-75d646b68c-ds8fm` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.145:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
Main Sub2API served from Pod UID `ab551367-6407-469a-8b13-7dc2c8258817`, and its
dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`08:36:53Z`, with Helper version `0.2.29`. `app.js`, `onboarding.js`,
`onboarding.css`, `guide-steps.js`, `public-guide.js`, and the native JS/CSS
bundles matched SHA-256 hashes derived from source. Unauthenticated portal,
admin, and Key guide routes returned 401. During `Recreate`, four Helper health
samples returned 503 from `08:36:40Z` through `08:36:50Z` and recovered at
`08:36:53Z`. All 63 main `/health` samples through `08:37:26Z` returned 200.

For configuration rollback, create a Git revert of
`9315143cc18a809ae93a5a3fe12084ef9829452b`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/e174eafebfe2454c0fd4a9f37fa51a113d53e0ea/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-17 03:12Z

GitOps commit `ec7a72795f04c9033ee04031a76b14399ece7375` changed only the Helper
image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-e174eafebfe2454c0fd4a9f37fa51a113d53e0ea`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-0c8b6846e3204ec02178a0a27378ff7b5adfc897`.
CI Test and build run `49962743429` and aligned release run `49964011620`
succeeded. The verified OCI index digest is
`sha256:bf4aa37528b331708f223591729f7800bd87666fe9deb4c3669cfb1503405b7b`,
with amd64 manifest
`sha256:e10c642de6a7c878d91fcb9e82611d70d839cf86323a3acda88f3d9cc70d6f6d`.
The Sub2API chart remains `0.1.34`; Helper version is `0.2.29`.

This build caches the `使用前必读` handbook with handbook pictures addressed by
ID and text revalidated by ETag, plus small static script updates. There is no
schema change. The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261217T030828Z.tar`
was mode `600`, 11,694,080 bytes, SHA-256
`16ea18922334e150c5fb75780fecfd2b6f330928499ab4ed2fdf1453bfc78095`.
SQLite integrity passed; the matching key and price catalog cache are included.
Running counts were zero.

By `03:15:09Z`, Argo CD `ops-docs` and `sub2api` were `Synced/Healthy` on the
deployment commit and chart `0.1.34`, respectively. Helper Pod
`sub2api-helper-7b5fbbd878-ftpfn` was Ready 1/1 with zero restarts and reported
the verified OCI index digest. The existing PVC remained Bound and Service
endpoint `10.42.0.147:8080` returned HTTP 200 with SQLite `quick_check` `ok`.
Main Sub2API served from Pod UID `ab551367-6407-469a-8b13-7dc2c8258817`, and its
dedicated Redis was Ready 1/1.

Public `/health`, `/_helper/healthz`, and `/_helper/setup` returned HTTP 200 at
`03:15:25Z`, with Helper version `0.2.29`. `app.js`, `onboarding.js`,
`onboarding.css`, `guide-steps.js`, `public-guide.js`, `feature.js`, the
subscription platform script, and the native JS/CSS bundles matched SHA-256
hashes derived from source. Unauthenticated portal, admin, and Key guide routes
returned 401. During `Recreate`, one Helper health sample returned 503 at
`03:14:43Z` and recovered at `03:14:46Z`. All 60 main `/health` samples through
`03:15:26Z` returned 200.

For configuration rollback, create a Git revert of
`ec7a72795f04c9033ee04031a76b14399ece7375`. Data recovery requires preserving
the current Helper data and pairing the previous image with a restored copy of
the matching pre-upgrade archive above. Never run the previous image against
potentially migrated data; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/0c8b6846e3204ec02178a0a27378ff7b5adfc897/docs/deployment.md#升级与回滚).

#### Verified Helper deployment: 2026-12-19

Official Helper [release `v0.2.30`](https://github.com/AaronYang0628/sub2api-helper/releases/tag/v0.2.30)
is from source commit `a85fb75cb8e3d4e5e8661fb4b676541550456213`. Test and build
run `50422225327` and aligned release publish run `50423383392` succeeded.
GitOps commit `45176b7ca0f3dfdef0569db2b350848ebc5cfdc8` changed only the Helper
image to `ghcr.io/aaronyang0628/sub2api-helper:0.2.30`. The verified OCI index
digest is `sha256:fcc71c1a1179e552bae3b0e5b100742eca21fd0192155a2efb01898746c17700`,
with amd64 manifest
`sha256:7053ab9490060da3f3f78840044da8e905f99d75420e3a98e2061ec510b3e103`.

Release highlights include per-page loading and asset cache/compression
optimizations, group break-even and OpenDesign/OpenScale expense tools, polls,
execution archive/review, and handbook Markdown support. The release adds
`polls_questions`, `polls_votes`, and `polls_tallies`; follow the
[upstream upgrade instructions](https://github.com/AaronYang0628/sub2api-helper/blob/v0.2.30/docs/deployment.md),
which require backing up both the Helper database and key.

The single protected pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261219T011938Z.tar`
was mode `600`, 11,704,320 bytes, SHA-256
`2307a08d71e5c623aacc24ad044fd679eddc675eb477e9274a55ed6324961746`. It includes
`data/helper.db`, its matching key, and price catalog cache; SQLite integrity
passed. Consistent read counts for `gallery_runs`, `gallery_rounds`, and
`benchmark_runs` were all zero.

By `01:22Z`, `ops-docs` and `sub2api` were `Synced/Healthy`, with the docs
operation `Succeeded`; the Sub2API chart was `0.1.35`. Helper Pod
`sub2api-helper-648f559dcb-nl4fm` was Ready 1/1 with zero restarts and ran the
verified index digest. The Helper data PVC remained Bound with its existing UID.
Internal and public health returned HTTP 200, Helper health reported `0.2.30`,
and SQLite `quick_check` passed with the poll tables present. Public setup
returned 200; unauthenticated portal, admin, and poll routes returned 401. Nine
static asset checks matched release hashes; `polls.js` returned gzip encoding
and an ETag, and a matching `If-None-Match` request returned 304. Sub2API and
dedicated Redis were Ready at verification time. Four Helper health samples
returned 503 from `01:22:39Z` through `01:22:48Z`, then recovered at
`01:22:51Z`; all 143 Sub2API `/health` samples through `01:24:28Z` returned 200.

For configuration rollback, revert
`45176b7ca0f3dfdef0569db2b350848ebc5cfdc8`. Actual data recovery must restore
the pre-upgrade snapshot and pair it with the old image; do not run the old
image against data containing the new polls tables. See the
[upstream recovery instructions](https://github.com/AaronYang0628/sub2api-helper/blob/v0.2.30/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-21

Helper source commit
[`f6a93a234c462cc0fcf272fbec511605074612ed`](https://github.com/AaronYang0628/sub2api-helper/commit/f6a93a234c462cc0fcf272fbec511605074612ed),
released at `2026-12-21T05:54:43Z`, adds group-based paid-subscription tracking
and opt-in break-even meters. Test and build run `50739432800` and aligned
release publish run `50740734856` succeeded. GitOps commit
`32258aef0bc26282e9ec03928410679928bf54a8` changed only the Helper image from
`ghcr.io/aaronyang0628/sub2api-helper:sha-0c8b6846e3204ec02178a0a27378ff7b5adfc897`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-f6a93a234c462cc0fcf272fbec511605074612ed`.
The OCI index digest is
`sha256:ebb0035f649ee562e5a7863c81228c0f50a513c8fcfa8d913c4071025145b3d9`;
its amd64 manifest is
`sha256:f692934a6884c2f20cce39ab0e4f8d95bff0bf81c4344bc62d0d29330f5c5b8e`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261221T062757Z.tar`
was mode `600`, 11,806,720 bytes, SHA-256
`3be4bcf836e389dd91d8a7804e3b5a5a6b3c52be009a91a24e0f0b1246cee7e7`.
It contains `data/helper.db`, the matching key, and price catalog cache; SQLite
integrity passed and running gallery, round, and benchmark counts were zero.
The source adds idempotent index `idx_cashbook_subscriptions`.

At `06:33Z`, `ops-docs` and `sub2api` were `Synced/Healthy` on the GitOps
revision and chart `0.1.35`. Helper Pod
`sub2api-helper-75876dd4bc-q78b4` was Ready 1/1 with zero restarts and the
expected runtime index digest. Its existing PVC remained Bound with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; endpoint `10.42.0.198:8080` was ready.
Sub2API Pod UID `bd215983-b017-4845-bc98-009b09c448ff` and Redis were ready.
Internal and public `/health` returned HTTP 200; Helper health and settings
reported `0.2.30`, settings had no Helper injection marker, and public HTML root
had exactly two. SQLite `quick_check` passed and the new index existed. Public
`group-costs.js`, `group-costs.css`, `app.js`, and `feature.js` matched source
hashes. Continuous availability sampling was not performed.

For configuration rollback, revert GitOps commit
`32258aef0bc26282e9ec03928410679928bf54a8` to the prior image. For data
recovery, preserve current Helper data and pair the old image with a restored
copy of the pre-upgrade archive above; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/f6a93a234c462cc0fcf272fbec511605074612ed/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-21

Official Helper commit
[`0831f8bfef794dcd67105cfaba5098b678dbfdfb`](https://github.com/AaronYang0628/sub2api-helper/commit/0831f8bfef794dcd67105cfaba5098b678dbfdfb)
adds annual subscription payment amortization, group cost allocations, and
break-even meters. Test run `50767168122` and release run `50768939130`
succeeded. GitOps commit
[`344a5aab81e3558fc8ec6e377e78c3ac1febb3c6`](https://github.com/AaronYang0628/docs/commit/344a5aab81e3558fc8ec6e377e78c3ac1febb3c6)
changed only the Helper image. The new release idempotently maintains or creates
SQLite index `idx_cashbook_subscriptions`; the Sub2API chart and app remain
`0.1.35` and `0.2.30`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261221T093038Z.tar`
was mode `600`, 11,806,720 bytes, SHA-256
`6072b436fdbdeb87a5cd0ee6f97ce085d2970ec8779e2991dda9588abeaf9ebd`; it
contains the database, key, and cache. SQLite `quick_check` passed and active
counts were zero. `ops-docs` and `sub2api` were `Synced/Healthy`; the Helper was
Ready 1/1 with zero restarts at endpoint `10.42.0.204:8080`, and its PVC remained
Bound with UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`. Internal and public
health returned HTTP 200, Helper reported `0.2.30`, SQLite integrity passed and
the index was present. Public settings had no injection marker; HTML root had
exactly two. The source-verified `group-costs` JS/CSS, `app.js`, and `feature.js`
were updated.

For configuration rollback, revert GitOps commit
`344a5aab81e3558fc8ec6e377e78c3ac1febb3c6`. For data recovery, preserve the
current Helper data and pair the prior image only with a restored copy of the
pre-upgrade archive above; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/0831f8bfef794dcd67105cfaba5098b678dbfdfb/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-21 11:48Z

Helper source commit
[`5472a5479fc6e21f79957e617a0f7264f1d180fb`](https://github.com/AaronYang0628/sub2api-helper/commit/5472a5479fc6e21f79957e617a0f7264f1d180fb)
adjusts annual payment selection for group cost allocations. CI run
`50790215785` and release publish run `50791800723` succeeded. GitOps commit
`6b4848302f7e5e4fb74e6b00681c9b925e0238bd` changed only the Helper image to
`ghcr.io/aaronyang0628/sub2api-helper:sha-5472a5479fc6e21f79957e617a0f7264f1d180fb`.
There is no schema change; `idx_cashbook_subscriptions` remains.

Two valid protected pre-upgrade snapshots were created during overlapping
backup workers. The primary archive is
`preupgrade-20261221T114810Z.tar` (11,847,680 bytes, mode `600`, SHA-256
`810745e6597ff531da09ebf55b78bdc1731acf02dadff728c26a883e0ba6f281`); the
earlier archive is `preupgrade-20261221T114614Z.tar` (11,806,720 bytes, mode
`600`, SHA-256
`845cea1384a326d4dd6dff45ad92c6dd12aedf963bb10e55347f235a5b9f47f5`).
Both passed database integrity checks and include the key and price cache;
active gallery, round, and benchmark counts were zero.

At approximately 11:48Z, `ops-docs` revision `6b48483` and Sub2API chart
`0.1.35` were `Synced/Healthy`. The Helper Pod was Ready 1/1 with zero restarts
and the expected runtime image; its endpoint `10.42.0.207:8080` and PVC
remained ready and Bound. Internal Sub2API `/health` and Helper
`/_helper/healthz` returned HTTP 200; Helper reported `0.2.30`, SQLite
`quick_check` passed, and the existing index was present. The main Sub2API Pod
and Redis remained ready; public `/health` returned HTTP 200, and HTML injection
and group-cost asset checks passed. No continuous sampling was performed.

For deployment rollback, revert GitOps commit
`6b4848302f7e5e4fb74e6b00681c9b925e0238bd` to the prior Helper image. If data
recovery is needed, restore a pre-upgrade snapshot and pair it with the old
image; see the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/5472a5479fc6e21f79957e617a0f7264f1d180fb/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-22

Helper source commit
[`470ca2754ae3ea2760e71d2acfd8b2a444a86a6f`](https://github.com/AaronYang0628/sub2api-helper/commit/470ca2754ae3ea2760e71d2acfd8b2a444a86a6f)
(`0.2.30`), released at `2026-12-22T03:47:59Z`, reconciles model deductions
and compares group fees at original subscription prices. Test and build run
`50966297525` and aligned release publish run `50967850830` succeeded. The OCI
index digest is
`sha256:28c7e7e51b81a3de38ee76e4283db9e60bdd35879f9a5265bd903dcf3839bfdd`;
the amd64 manifest is
`sha256:f42d21b5e2ab8959735f1c999777b3ce606475f2d5d4745d421a8cdbafa8f11a`.
GitOps commit `5dd972124180b67be3087c2f48cea2fc64532939` changed only the Helper
image from the prior `sha-5472a5479fc6e21f79957e617a0f7264f1d180fb` tag.
The source diff changes only the group-costs UI and adds no database schema
change; `idx_cashbook_subscriptions` remains.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261222T041600Z.tar`
is mode `600`, 11,816,960 bytes, SHA-256
`3b8400cfc901e334181717633fe7344bdb2c73fa418b8e59cbf2b155787c292b`. It passed
SQLite integrity validation and contains the database, matching key, and price
catalog cache. Its consistent snapshot recorded one running gallery job and
round, with zero running benchmarks.

Argo CD `ops-docs` and `sub2api` were `Synced/Healthy`; Sub2API chart `0.1.36`
remained healthy. Helper Pod `sub2api-helper-65586b7d8c-d246l`
(`f12e6d3f-2ff0-4838-95d4-3470a46ab352`) was Ready 1/1 with zero restarts and
ran the expected index digest at `10.42.0.214:8080`. Its PVC remained Bound with
UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`. Internal and public health returned
HTTP 200; Helper health reported `0.2.30`. Public settings reported Sub2API
`0.2.31` without a Helper marker; HTML root had two Helper markers.
`group-costs.js` and `group-costs.css` hashes matched source. SQLite
`quick_check` passed and the existing index was present. The gallery round
captured in the snapshot was later marked interrupted during Helper restart;
no gallery jobs remained after rollout.

#### Verified Helper deployment: 2026-12-23

Helper source commit
[`628eec88e4c6882a2f8c692fd51593757888b4c0`](https://github.com/AaronYang0628/sub2api-helper/commit/628eec88e4c6882a2f8c692fd51593757888b4c0),
released at `2026-12-23T07:55:52Z`, adds scheduled group promotions, pricing
sync, and break-even recommendations. Test run `51281005831` and aligned
release run `51282672095` succeeded. The OCI index digest is
`sha256:be44f11dd1c647c1e0db11ad71727d34f6cfae5df5a76e19294e3976add50630`,
with amd64 manifest
`sha256:4d102fbc0a7fd07934bd85643e8eb90891debc01d0178f6dc406ea1ad7d65287`.
GitOps commit `3c3c674edf71227ec850d3c52919577f8607dfbe` changed only the Helper
image from `sha-470ca2754ae3ea2760e71d2acfd8b2a444a86a6f` to
`sha-628eec88e4c6882a2f8c692fd51593757888b4c0`. The source adds table
`group_campaigns` and idempotent index `group_campaigns_open`.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261223T082607Z.tar`
was mode `600`, 11,837,440 bytes, SHA-256
`a253519016a7fc85fd89b84987f7fd9c65179f481a38a65c52d6650af25e82ab`. It
contains the Helper database, matching key, and price cache; SQLite integrity
passed and active gallery, round, and benchmark counts were zero.

By `08:29Z`, `ops-docs` revision `3c3c674` and Sub2API chart `0.1.37` were
`Synced/Healthy`. Helper Pod `sub2api-helper-7f9f496469-6jsz2`
(`254108bc-48d4-40bb-b0eb-452319495e72`) was Ready 1/1 with zero restarts and
the expected runtime index digest. Endpoint `10.42.0.233:8080` was ready and
the PVC remained Bound with UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`.
Internal Helper health reported `0.2.30`; SQLite `quick_check` returned `ok`
with the table and index present. Public `/health`, `/_helper/healthz`, and
`/_helper/setup` returned HTTP 200. Public settings reported Sub2API `0.2.32`
with no Helper marker; HTML root had two injection markers. Main Sub2API and
dedicated Redis were healthy. Continuous sampling was not performed.

For configuration rollback, revert GitOps commit
`3c3c674edf71227ec850d3c52919577f8607dfbe` to the prior image. For data
recovery, restore the pre-upgrade archive above and pair it with the prior
image. Follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/628eec88e4c6882a2f8c692fd51593757888b4c0/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-24

Helper source commit
[`5e194dccc2f7a53a59d7093c336ba262a13f9306`](https://github.com/AaronYang0628/sub2api-helper/commit/5e194dccc2f7a53a59d7093c336ba262a13f9306),
released at `2026-12-24T03:37:20Z`, adds a daily model-latency panel and shares
public group usage with members. Test and build run `51501992176` and aligned
release publish run `51503472959` succeeded. GitOps commit
`591935e3e55e2ff4901aaecbc2b408427ddf29d9` changed only the Helper image from
`sha-628eec88e4c6882a2f8c692fd51593757888b4c0` to
`sha-5e194dccc2f7a53a59d7093c336ba262a13f9306`. The OCI index digest is
`sha256:24ab8853182f2924debd3bc9e6b6899d97883add95c561ff7bef338145351b25`,
with Linux amd64 manifest
`sha256:a3dd2cf7f13c622a996d1349bb8ba427a289ef3872a6d324c92525d371cf0aa7`.
No database schema changes were added.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261224T035743Z.tar`
was mode `600`, 11,837,440 bytes, SHA-256
`3d54350f4f9082fc6abff91a18cc4ddb169d7958e79449fa3223577878100d76`. It
contains the Helper database, matching key, and price catalog cache. SQLite
integrity passed; running gallery and benchmark counts were zero.

At `2026-12-24 04:02:55Z`, `ops-docs` and `sub2api` were `Synced/Healthy`;
Sub2API remained on chart `0.1.37`. Helper Pod `sub2api-helper-cccb45764-5zwzs`
was Ready 1/1 with zero restarts and the expected OCI index digest. Its existing
PVC remained Bound with UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; endpoint
`10.42.0.235:8080` was ready. Internal and public health returned HTTP 200;
Helper health reported `0.2.30`. Public settings reported Sub2API `0.2.32`
without a Helper marker; HTML root had two Helper markers. `model-latency.js`,
`model-latency.css`, `group-costs.js`, and `app.js` matched source SHA-256
hashes. Redis remained 1/1 ready.

For configuration rollback, revert GitOps commit
`591935e3e55e2ff4901aaecbc2b408427ddf29d9` to the prior Helper image. For data
recovery, preserve current Helper data and pair the previous image with a
restored copy of the pre-upgrade archive; see the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/5e194dccc2f7a53a59d7093c336ba262a13f9306/docs/deployment.md#upgrade-and-rollback).

#### Verified Helper deployment: 2026-12-24 08:11Z

Helper source commit
[`d909db5a3e119d35b798ea1742c1cb9da8818732`](https://github.com/AaronYang0628/sub2api-helper/commit/d909db5a3e119d35b798ea1742c1cb9da8818732)
reconciles model deductions and shows complete subscription allocations with
numeric pricing formulas to all portal viewers. Test and build run
`51531022801` and aligned release publish run `51532523273` succeeded. GitOps
commit `a56e4725adbb8ebb268be491cdabca493d1d2c05` changed only the Helper image
from
`ghcr.io/aaronyang0628/sub2api-helper:sha-5e194dccc2f7a53a59d7093c336ba262a13f9306`
to
`ghcr.io/aaronyang0628/sub2api-helper:sha-d909db5a3e119d35b798ea1742c1cb9da8818732`.
Its OCI index digest is
`sha256:739d35d2d5d464b7a137e386644e87f4274fbd62843b7afd7724d4e5f6e4a613`;
the Linux amd64 manifest is
`sha256:badd4ecf292385ec57b1c5cd0af10e1c3404fcf69b8f5d182ec6a1bb8ed350b6`.
The source diff adds no SQLite schema change; the existing subscription index
remains.

The protected pre-upgrade archive
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261224T080952Z.tar`
was mode `600`, 11,837,440 bytes, SHA-256
`dd6935a852d511759549927d62f39e27eeb81f06055512ccf08fddb920718cb4`. SQLite
integrity passed and running gallery, round, and benchmark counts were zero.
The gallery round that had been running earlier completed before this snapshot;
its final record had 12 successful and 1 failed item.

By `2026-12-24 08:12Z`, `ops-docs` and `sub2api` were `Synced/Healthy`;
Sub2API remained on chart `0.1.37`. Helper Pod `sub2api-helper-68d9f5b587-xs2j2`
was Ready 1/1 with zero restarts and the verified OCI index digest. Its existing
PVC remained Bound with UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; endpoint was
ready at `10.42.0.243:8080`. Internal and public health returned HTTP 200.
Helper health reported `0.2.30`; public settings reported Sub2API `0.2.32`
without a Helper marker, and HTML root had two Helper markers. The
`group-costs.js`, `group-costs.css`, `feature.js`, and `style.css` hashes matched
source. The existing cashbook subscription index and group campaign table were
present.

For configuration rollback, revert GitOps commit
`a56e4725adbb8ebb268be491cdabca493d1d2c05` to the prior Helper image. For
recovery, preserve current Helper data and pair the prior image with a restored
copy of the pre-upgrade archive; follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/d909db5a3e119d35b798ea1742c1cb9da8818732/docs/deployment.md#upgrade-and-rollback).

Git commit `f938da3` adds the separate Git-owned
`manifests/sub2api-helper-ingress.yaml`, included by
the root kustomization. It routes only the `/_helper` prefix on
`token.72602.space`; existing host routes remain separate and Helper ingress
access logging is disabled. Setup is at
`https://token.72602.space/_helper/setup`; health is
`https://token.72602.space/_helper/healthz`.

#### Verified Helper UI and production cutover: 2026-12-07

GitOps commit `d80f45f2826608c080ac38ff0bf3a2aa8d2dca20` added
`manifests/sub2api-web.yaml` and `manifests/sub2api-beta-ingress.yaml`;
`argocd/ops-docs` directly manages both. At `2026-12-07 06:14:10 UTC`, the
parent was `Synced/Healthy`, operation `Succeeded`. DNS
`token-beta.72602.space` points to `47.110.67.161` (TTL 600); its
`lets-encrypt` Certificate is Ready and Order valid. The TLS Secret is
`token-beta.72602.space-tls`.

The later GitOps commit
`c64e48c50a25d89a26016809a89fb1d97c17746d` enabled native Helper UI injection.
The Sub2API child App remains on chart `0.1.32`, `Synced/Healthy`. The Helper
image did not change; with `HELPER_NATIVE_UI=true`, its `Recreate` rollout
completed with the Pod Ready and zero restarts, and its PVC remained Bound.
The beta nginx ConfigMap passed `nginx -t`; its probe is `8081/healthz`, and
the Service exposes only port `8080`. Exact header pass-through maps and
document dispatch are deployed.

The production cutover commit
`838bfd960ee0274bcb5c8f580ffee271170ba71f` was observed by `ops-docs` at that
exact revision, `Synced/Healthy`, with automated operation `Succeeded`. The
`sub2api` Application was `Synced/Healthy` on chart `0.1.32`;
`ingress-nginx` was `Synced/Healthy` on `4.15.1`. Production
`token.72602.space` now routes `/` to `sub2api-web:80`; its 39 explicit direct
paths route to `sub2api:8080`, while the existing `/_helper` Ingress routes to
`sub2api-helper:8080`. Beta keeps `/` on the web Service and direct/API paths
on Sub2API. Both host certificates are Ready. The web Pod was Ready and passed
`nginx -t`; its Service targetPort is `8080`. Sub2API and Helper endpoints
were Ready, and the Sub2API Deployment was 1/1 Ready. Its Pod and latest
ReplicaSet were created on December 2, before the route change; the route
change did not roll out the main Deployment.

With no credentials, TLS 1.3 verified GET requests to production `/` and
`/api/v1/settings/public` returned HTTP 200; the root was `text/html` with
exactly two literal `data-sub2api-helper-native` markers, and public settings
was `application/json` with zero markers. Production `/health` and
`/_helper/healthz` also returned HTTP 200; Helper health reported version
`0.2.27`. Beta `/` and `/api/v1/settings/public` both returned HTTP 200 over
TLS 1.3. Earlier beta checks also returned `/admin/groups` as HTTP 200
`text/html` with exactly two markers and `/_helper/native.js` as HTTP 200
`application/javascript`. No response bodies were output or stored. The main
Sub2API image remains unchanged; Pod UID
`ff3066c2-34e1-439b-9b9e-5b028212caa3`, generation `35/35`.

Production `session_binding_enabled` remains unverified. Native Helper admin
actions fail closed when that setting is true or unknown. No credentials,
model requests, or browser admin mutations were used; row buttons and guide
behavior that require an admin browser login remain unverified.

Beta is for authorized testing. Keep browser login sessions separate from the
production domain. The Helper and its PVC are shared with production: guide,
email, and scheduler writes can affect production data or users. Use controlled
test objects only. To roll back the production route cutover, Git-revert
`838bfd960ee0274bcb5c8f580ffee271170ba71f` and let `ops-docs` synchronize it;
this returns production `/` to direct Sub2API while leaving the beta route
available. To roll back beta injection, Git-revert
`c64e48c50a25d89a26016809a89fb1d97c17746d` and let `ops-docs` synchronize it.
To remove the beta entrance, Git-revert
`d80f45f2826608c080ac38ff0bf3a2aa8d2dca20` and let `ops-docs` synchronize it.
Do not apply manual `kubectl` changes.

#### Verified rollout and isolation: 2026-11-30

The chart remained `0.1.31`. The Helper data PVC was Bound at `1Gi` on
`local-path`. The public health endpoint returned
`{"status":"ok","version":"0.2.24"}`; the setup connection page and its
JavaScript and CSS assets returned HTTP 200. An authenticated model stream was
not exercised.

For the GitOps isolation change `d3d32ca`, the Helper Deployment was set from
one replica to zero. The Helper had zero Pods and no Service endpoints; public
setup returned HTTP 503. Existing `/` and `/login` pages returned HTTP 200,
and unauthenticated `/v1/models` returned HTTP 401. The root page SHA-256
matched preflight `96219d9615b5c9965a2a0169fe36591e18b7f8a418f89263ccae4a8d9997ec64`
after normalizing its dynamic CSP nonce. The original Sub2API Deployment
generation remained `34` and its Pod was unchanged. Git commit `8f080f9`
restored the Helper to one replica. The new Pod was 1/1 Ready with zero
restarts, and both internal and public health checks returned HTTP 200.

Review the manifest diff and rendered object set before publishing. Keep the
Helper Deployment and Service additions confined to `extraDeploy`, and keep
the Helper Ingress in its separate manifest. Reconcile the Git parent before
the child:

```bash
git -C /home/aaron/Ops/docs diff --check
git -C /home/aaron/Ops/docs diff -- manifests/sub2api-argocd.yaml \
  manifests/sub2api-helper-ingress.yaml manifests/kustomization.yaml

argocd app get ops-docs --hard-refresh
argocd app sync ops-docs --revision main
argocd app wait ops-docs --sync --health --timeout 300
argocd app get sub2api --hard-refresh
argocd app sync sub2api
argocd app wait sub2api --sync --health --timeout 600
```

For an isolation check, change only the Helper Deployment replica count to `0`
in Git, publish and reconcile the parent and child, then verify the existing
`GET /` and `/login` pages still load and unauthenticated `GET /v1/models`
returns `401`. Confirm the Helper setup endpoint is unavailable, then restore
the replica count through a Git change and reconcile again. The root page uses
a dynamic CSP nonce; normalize the nonce in its HTML before comparing hashes.

#### GitOps rollback

Remove the Helper Ingress first by reverting its Git change and reconciling
`ops-docs`. Then remove only the Helper Service and Deployment entries from
`extraDeploy` in a separate Git revert and reconcile the parent and child. Keep
`application/sub2api-helper-data`: the PVC is independent and must be preserved
during rollback. Do not use a standalone Helm release or delete the PVC.

#### Verified Helper deployment: 2026-12-28

Helper v0.2.33 was deployed by GitOps commit
`46514b0808504fdb54c7a47eeb5eef288fe8c24c`, which changed only the Helper image
in `manifests/sub2api-argocd.yaml`. The OCI index digest is
`sha256:f774e82d98ec9a7606cb4516a2d1803aee9d33139ae5cf1f01c90f4166ec9aaa`;
the Linux amd64 manifest is
`sha256:b58ed79dde05503e2176d1f21efa6351ec5c814c6ba66db4ca72f31cde776f9c`.
The pre-upgrade image was
`ghcr.io/aaronyang0628/sub2api-helper:sha-d909db5a3e119d35b798ea1742c1cb9da8818732`
with runtime index digest
`sha256:739d35d2d5d464b7a137e386644e87f4274fbd62843b7afd7724d4e5f6e4a613`.

The protected backup is
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261228T080508Z`
(directory mode `700`, files mode `600`). `helper-data.tar` is 12,011,520 bytes,
SHA-256
`5928952e33db27965132c1bee4728074865b6b66f8007d63d9b9e771951728d`; it
contains the full `/data` tree, including `helper.db`, WAL/SHM files, the
matching `helper.db.key`, and price cache. The 11,169,792-byte
`helper.db.snapshot` is a consistent SQLite online-backup snapshot with SHA-256
`f9548a05de8ce86109c5447aae706af4491f9aac894a0e2af77aae49df1d4cbf`.
`PRAGMA integrity_check` on a copy returned `ok`, and all recorded checksums
passed. Argo self-healed the temporary scale-to-zero attempt, so recovery uses
the online snapshot with the matching key from the full archive; retain the raw
archive and its sidecars as well.

ArgoCD reported parent `ops-docs` and child `sub2api` `Synced/Healthy`; the child
remained on chart `0.1.38`. Helper Pod `sub2api-helper-67f494fdbf-hbs2j` was
Ready 1/1 with 0 restarts and runtime image ID matching the target index digest.
The `application/sub2api-helper-data` PVC remained Bound at 1Gi with UID
`pvc-6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; the Service endpoint was
`10.42.0.249:8080`. Internal and public `/_helper/healthz` returned
`{"status":"ok","version":"0.2.33"}`. Public setup returned HTTP 200; all 31
referenced JS/CSS assets returned HTTP 200 with cache version
`e4f2ff50fc9c`. The HTML root returned HTTP 200 with two Helper markers, and
public JSON settings returned HTTP 200 with none.

Main Sub2API remained on chart `0.1.38` / app `0.2.33`, image digest
`sha256:6df01dfa185746d03080e301502e8ee25839fc4d06a2c01c115e052a4c3f1d7d`;
its Deployment was 1/1 with 0 restarts, internal `/health` returned
`{"status":"ok"}`, and public `/health` returned HTTP 200. Dedicated Redis was
1/1 Ready with endpoint `10.42.0.16:6379` and two historical restarts.

For rollback, preserve current Helper data separately, revert GitOps commit
`46514b0808504fdb54c7a47eeb5eef288fe8c24c`, and restore the pre-upgrade
`helper.db.snapshot` with its matching `helper.db.key` before starting the prior
`sha-d909db5a3e119d35b798ea1742c1cb9da8818732` image. Do not start the old
image against migrated data.

#### Verified Helper deployment: 2026-12-28 (source e69981d)

Source commit `e69981d68f78f16c640a0fbd04ee3db185c8d7a2` was published as
`ghcr.io/aaronyang0628/sub2api-helper:sha-e69981d68f78f16c640a0fbd04ee3db185c8d7a2`.
Upstream CI Test/build run `52282303869` and aligned release publish run
`52283883204` succeeded. The OCI index digest is
`sha256:8c3b56ace45720d7674447ad6cf2c40d09f677ab38465ca07e358f706e914bc8`;
the Linux amd64 manifest is
`sha256:d3c3f8ace56845b4b445d951d82e0619e0b07adfe9a05caaaf46e4456cafb490`.
The previous live image was
`ghcr.io/aaronyang0628/sub2api-helper:0.2.33`, with index digest
`sha256:f774e82d98ec9a7606cb4516a2d1803aee9d33139ae5cf1f01c90f4166ec9aaa`
and amd64 manifest
`sha256:b58ed79dde05503e2176d1f21efa6351ec5c814c6ba66db4ca72f31cde776f9c`.

The protected pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261228T124035Z` has
directory mode `700` and file mode `600`. `helper-data.tar` is 11,878,400 bytes
(SHA-256 `8cf5c3a1c7d552de76835875a00ff755167f4c576d0efb20f442e9de7e3da027`);
`helper.db.snapshot` is 11,169,792 bytes
(SHA-256 `07f93e7d913b68e5dbf3df5c7b985080058171abb25e426374946c7dee9c6cfe`);
the price cache is 705,432 bytes
(SHA-256 `b1f3c7291e742f2a1235feffd3cc8150e7f9e54255ec8eff776b578543dfbf54`).
The archive includes the matching key and cache. All artifacts were nonempty,
archive listing and checksums passed, and SQLite `quick_check` and
`integrity_check` returned `ok`. No active gallery jobs, unfinished gallery
runs or rounds, or active benchmarks were present before the snapshot or final
checks.

GitOps commit `f20b1a56dbcf2b05934e1ffc0261a820babad956` changed only the image
field in `manifests/sub2api-argocd.yaml`. Parent `ops-docs` was
`Synced/Healthy` at the full revision (sync finished `12:48:14Z`); child
`sub2api` was `Synced/Healthy` on chart `0.1.38` (sync finished `12:47:31Z`).
By `2026-12-28T12:53:27Z`, Helper Deployment generation was `36/36`; Pod
`sub2api-helper-64659d8776-f4q9v` was Ready 1/1 with zero restarts and runtime
index digest matching the target. PVC
`application/sub2api-helper-data` was Bound at 1Gi with UID
`pvc-6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`; Service endpoint was
`10.42.0.252:8080`. Internal and public Helper health returned HTTP 200 with
`{"status":"ok","version":"0.2.33"}`. Public HTML root returned HTTP 200 with
exactly two `data-sub2api-helper-native` markers; JSON public settings returned
HTTP 200 with zero markers. Main Sub2API internal and public `/health` returned
HTTP 200, and its Pod was Ready with zero restarts. No service or data errors
were observed; downtime and probe gaps were not continuously measured.

For deployment rollback, Git-revert
`f20b1a56dbcf2b05934e1ffc0261a820babad956` to restore the prior `:0.2.33`
image. Preserve current data; if data recovery is required, restore the matching
pre-upgrade snapshot and key from this backup before starting the old image.
Never start the old image against data migrated by the new image.

#### Verified Helper deployment: 2026-12-30 (source 0334fbc)

Helper source commit `0334fbc95d1ef828c028defbaf96c0744f93a1e3`, version
`0.2.33`, was published as
`ghcr.io/aaronyang0628/sub2api-helper:sha-0334fbc95d1ef828c028defbaf96c0744f93a1e3`.
Upstream CI Test/build run `52492713487` and aligned release publish run
`52494396430` succeeded. The OCI index digest is
`sha256:950fc0e484f7504f71d896babacfb5f38e9db5388c9b2c1382b29e9e3247cd52`;
the Linux amd64 manifest is
`sha256:90d13350d575879caf1236c7431103911a83d32482cf28a0d81568e2290a336f`.
The prior image
`ghcr.io/aaronyang0628/sub2api-helper:sha-e69981d68f78f16c640a0fbd04ee3db185c8d7a2`
had OCI index digest
`sha256:8c3b56ace45720d7674447ad6cf2c40d09f677ab38465ca07e358f706e914bc8`
and amd64 manifest
`sha256:d3c3f8ace56845b4b445d951d82e0619e0b07adfe9a05caaaf46e4456cafb490`.
The source diff adds the single-page console layout and campaign/business UI
updates; version remains `0.2.33`. No SQLite store/schema or SQL migration
files changed.

The protected pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261230T015007Z` has
directory mode `700` and artifact mode `600`. `helper-data.tar` is 16,168,960
bytes (SHA-256
`adde00c34427e9ff0e5bd04866cbfbcde822a0dda61a56a3202f27f6d211cc6a`), and
`helper.db.snapshot` is 11,169,792 bytes (SHA-256
`64b356d2ff0a620980a09caccc1f75903a37be916f66b9b0776b0549bf8c94d7`). The
archive contains `/data`, `helper.db`, WAL/SHM, the matching `helper.db.key`,
and the 705,337-byte price cache. The standalone key matched the archived key
byte-for-byte; its value and hash are intentionally not recorded. All artifacts
were nonempty, archive listing and checksums passed, and SQLite `quick_check`
and `integrity_check` returned `ok`.

Before rollout, one gallery run, round, and job were active; interruption had
been explicitly accepted and no manual cancellation occurred. The run ended
`failed` at `2026-12-30T01:58:21.304162Z`, and the round ended `interrupted` at
`2026-12-30T01:58:21.305892Z`; no running gallery job ID remained after
rollout. One campaign was already `running` with all six groups `active`; no
campaign was transitioning and no scheduled boundary was within 15 minutes.
It remained running with all six groups active after rollout; its next boundary
was `2026-12-31T01:46:17.993751Z`.

GitOps commit `3d266a056f83a56fb4d8837fcda777f059c43420` changed only the Helper
image field in `manifests/sub2api-argocd.yaml`. Parent `ops-docs` was
`Synced/Healthy` at the full commit; sync finished at `01:59:18Z`. Child
`sub2api` was `Synced/Healthy` on chart `0.1.38`; sync finished at
`01:58:21Z`. By `2026-12-30T02:09:20Z`, Helper was 1/1 Ready with 0 restarts,
the target image and runtime digest matched, and PVC
`application/sub2api-helper-data` remained Bound with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`, mounted at `/data`. Service endpoint
was `10.42.0.7:8080`. Internal and public Helper health returned HTTP 200 with
version `0.2.33`; the HTML root returned HTTP 200 with exactly two Helper
markers, and public JSON settings returned HTTP 200 with none. Internal and
public main Sub2API `/health` returned HTTP 200; its Pod remained Ready and
unchanged with 0 restarts. Existing environment variable names, `Recreate`
strategy, and routes were preserved. The old Pod stopped at `01:58:21Z`; the
new Pod was Ready at `01:58:50Z` (about 29 seconds). One readiness refusal at
`01:58:40Z` was followed by successful health checks.

For deployment rollback, revert GitOps commit
`3d266a056f83a56fb4d8837fcda777f059c43420` to restore the prior
`sha-e69981d68f78f16c640a0fbd04ee3db185c8d7a2` image and preserve the PVC. If
data recovery is needed, restore the matching pre-upgrade snapshot and key
before starting the prior image.

#### Verified Helper deployment: 2026-12-30 (source 526d1ae)

Helper source commit `526d1ae8b827b80880fbb217276bb76cf0e80ee2`, version
`0.2.33`, passed CI test/build run `52755725993` and aligned release publish
run `52757379452`. Image
`ghcr.io/aaronyang0628/sub2api-helper:sha-526d1ae8b827b80880fbb217276bb76cf0e80ee2`
has OCI index digest
`sha256:8a42c83933a7fcb895dc8f3653a76a6b9ac78a6354961d662d7f0f463b82784e`
and Linux amd64 manifest
`sha256:37850ed2b4540f408082bbb2954a929bebd3119a49bf19e4ffd72eff96d3b7e6`.
Since source `0334fbc95d1ef828c028defbaf96c0744f93a1e3`, the diff includes
parent `c7116f69bf3646d2972b12cc3b54897a248c7480` (campaign dismissal,
monthly reward claims and economical award, and self-service balance-to-
subscription) plus the requested test fix. No SQL or SQLite schema migration
file was added. Before rollout, `subscription_exchange` was unconfigured; one
`monthly_rewards` automation was disabled, with no current-month snapshot or
unsettled reward.

The protected backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261230T154747Z` had
directory mode `700` and files mode `600`. `helper-data.tar` was 16,076,800
bytes (SHA-256
`7396f76143fafe2b2db3e7ef77a85398f98d4c3eba91587984f140c33641bbba`);
`helper.db.snapshot` was 11,169,792 bytes (SHA-256
`4836fdaf9f7c64208c760ac24432d70f2eb4743806dbaeb6d3dc365d94d05f50`). The
archive includes `/data`, `helper.db`, WAL/SHM, matching key, and cache;
artifacts were nonempty, listing and checksums passed, and SQLite
`quick_check` and `integrity_check` returned `ok`.

Preflight found zero gallery jobs, runs, and rounds. One campaign was running,
with no transition or start/end boundary within 15 minutes. The production
operations module and menu were visible to ordinary users. The release exposes
effective cashbook notes, including notes previously marked admin-only; this
visibility was explicitly accepted. No notes or other remarks were read or
recorded.

GitOps commit `0658ba72252d28412358644ce0c604711cd1937a` changed only the Helper
image field. `ops-docs` was `Synced/Healthy` at the full commit, operation
finished at `15:57:17Z`; child `sub2api` was `Synced/Healthy` on chart `0.1.38`.
Helper became Ready 1/1 with 0 restarts at `15:58:33Z`; target image and runtime
digest matched. Its PVC remained Bound with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`, mounted at `/data`. Internal and public
Helper health returned HTTP 200 with version `0.2.33`; public HTML root had
exactly two Helper markers and public JSON settings had zero. Main Sub2API
remained Ready with 0 restarts; internal and public `/health` returned HTTP
200. The Helper took 1m40.7s to pull and 1m53s from Pod creation to readiness;
one readiness connection refusal occurred, the first Argo wait timed out, and
a later wait passed. Existing environment variable names, `Recreate`, and
routes were preserved.

For rollback, follow the
[upstream Helper recovery guidance](https://github.com/AaronYang0628/sub2api-helper/blob/526d1ae8b827b80880fbb217276bb76cf0e80ee2/docs/deployment.md#升级与回滚):
cancel scheduled campaigns and end active campaigns, verify group multipliers
are restored, check that no subscription exchange orders are `needs_review`,
then back up current `/data`. Never start the prior
`ghcr.io/aaronyang0628/sub2api-helper:sha-0334fbc95d1ef828c028defbaf96c0744f93a1e3`
image against new monthly claim ledger states (`unclaimed`, `expired`, or
`forfeited`): its `_run_rewards()` can treat them as ready and double-pay.
Disable monthly rewards or restore the matching pre-upgrade database and key
only after checking actual downstream balance history. Preserve the PVC; an
image revert alone is not a complete data rollback.

#### Verified Helper deployment: 2026-12-31 (source 8b54fad)

Helper source commit `8b54fadf24e519895f9e63dc244af5d12b935c4a`, version
`0.2.33`, passed CI test/build run `52915564212` and aligned release publish
run `52917004895`. Image
`ghcr.io/aaronyang0628/sub2api-helper:sha-8b54fadf24e519895f9e63dc244af5d12b935c4a`
has OCI index digest
`sha256:0109f02781b184b5a9fee8db118ba43c9ecf9dd7f56ac1ca59cd972ab7e3d53d`
and Linux amd64 manifest
`sha256:b5781a4a03461642a3128e0ba1eb026d74bcae468e0afa416e782cff6d55f69c`.
Compared with source `526d1ae8b827b80880fbb217276bb76cf0e80ee2`, changes add
opt-in per-account fingerprint checks, batch monthly-reward statistics, and
subscription exchange fixes, and add mail-history deletion. No SQL or SQLite
schema migration was added. Fingerprint checks default off; legacy cross-model
fingerprint jobs may pause for reselection. The user explicitly accepted that
currently enabled subscription-exchange offers may become available to active
users.

The protected pre-upgrade backup
`/home/aaron/Ops/backups/sub2api-helper/preupgrade-20261231T073446Z` had
directory mode `700` and files mode `600`. `helper-data.tar` was 16,046,080
bytes (SHA-256
`5576d91a76da51fe420e3888f2c14c7d3bdb556b6d5676e22d0f2f25b9f5715c`);
`helper.db.snapshot` was 11,169,792 bytes (SHA-256
`068944e0c6aa754734e3e8c4b6f4288ad4e3c30f1455aca693f0551c72d79fd9`);
`SHA256SUMS` was 301 bytes. Listing and checksum validation and SQLite
`quick_check` and `integrity_check` passed. The archive contains the raw
database/WAL/SHM, matching key, and cache; no key material or hash is recorded.

Preflight at `07:32:04Z` found no active gallery jobs, runs, or rounds, no
campaign rows, and no transition or boundary within 15 minutes. GitOps commit
`366674ec70bb60767eef0b0ac8adaeaee3ca9974` changed only the Helper image
field. Parent `ops-docs` was `Synced/Healthy` at the full commit by `07:41:56Z`;
child `sub2api` was `Synced/Healthy` on chart `0.1.39` by `07:41:00Z`.

The Helper Pod was created at `07:41:00Z`, became Ready 1/1 with 0 restarts,
and its runtime index and amd64 manifest matched the target. PVC
`application/sub2api-helper-data` remained Bound with UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`, mounted at `/data`; environment names,
`Recreate`, and routes were intact. Internal and public Helper health returned
HTTP 200 with version `0.2.33`. Public HTML root returned HTTP 200 with exactly
two Helper markers, and JSON settings returned HTTP 200 with none. Main Sub2API
internal and public health returned HTTP 200; its Pod was unchanged since
`05:54:18Z`, Ready with 0 restarts. No post-upgrade aggregate status was run.
No SMTP rebind, menu sync, or Sub2API, Nginx, or other service modification
was performed.

For deployment rollback, revert GitOps commit
`366674ec70bb60767eef0b0ac8adaeaee3ca9974` to restore the prior image and
preserve the PVC. Before rolling back fingerprint behavior, stop fingerprint
checks, wait for in-flight requests, and reconcile any isolated accounts; the
prior image does not understand fingerprint isolation and could reopen account
scheduling. If data restoration is necessary, use the pre-upgrade backup and
matching key. The enabled subscription-exchange offers were exposed to active
users as explicitly accepted; individual offer details are not recorded.

#### Verified Helper deployment: 2026-12-31 (source e41d4f7)

Helper source commit `e41d4f7a8cd0579af136c99e9a351c1c231cf354`, version
`0.2.33`, passed CI test/build run `52960887168` (1,506 Python tests) and
aligned release publish run `52962620191`. Image
`ghcr.io/aaronyang0628/sub2api-helper:sha-e41d4f7a8cd0579af136c99e9a351c1c231cf354`
has OCI index digest
`sha256:f3282001c9bda34199a546e2c15822ac70fe6125081c20f71292983c2d3a94dd`
and Linux amd64 manifest
`sha256:ee36a71b2fd2936ee38b51e09d21db75ede354c8083b2c780208ee9ce8a95322`.
This source centralizes fingerprint scheduling and persists new-isolation
alerts with per-admin delivery tracking. It does not send notifications for
historical isolations, and no SQL or SQLite schema migration ran. Delivery of
new-isolation mail still depends on the existing SMTP configuration and
`users.read`; neither was changed or verified during this deployment.

The protected pre-upgrade backup is
`/home/aaron/Ops/backups/sub2api-helper/20261231T124800Z`; its directory is
mode `700`, and the archive and checksum file are mode `600`. The archive
contains the SQLite online snapshot, source-side WAL/SHM copies, matching key,
and cache. Archive integrity and checksum validation passed; the extracted
snapshot passed SQLite `quick_check` and `integrity_check`.

Preflight at `12:30:19Z` found no running gallery jobs, no running or
unfinished gallery runs or rounds, no benchmark runs, and no campaign rows.
GitOps commit
`aae2affeaa37af7a099b3b5b3d69631c8aa0dc93` changed only the Helper image
field. Parent `ops-docs` synced at `12:58:16Z`; child `sub2api` remained
`Synced/Healthy` on chart `0.1.39`. The Helper Pod was created at `12:56:52Z`,
started at `12:58:31Z`, and is Ready 1/1 with zero restarts. Its runtime OCI
index digest matches the target. The main Sub2API Pod remained
`sub2api-6d9d65dfdb-ttv4z`, Ready with zero restarts; application version
`0.2.34` and chart `0.1.39` were unchanged.

The Helper Deployment remains `Recreate`; its environment variable names and
`/data` mount are unchanged. PVC `application/sub2api-helper-data` remains
Bound with UID `6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`. Internal and public
Helper health returned HTTP 200, `ok`, version `0.2.33`; internal and public
Sub2API health returned HTTP 200. Public HTML root returned two Helper markers,
and JSON root returned none. `/_helper` routes to `sub2api-helper:8080`; API
and health routes remain on `sub2api:8080`, with `/` served by
`sub2api-web:80`.

For deployment rollback, revert GitOps commit
`aae2affeaa37af7a099b3b5b3d69631c8aa0dc93` and preserve the PVC. Before
rolling back fingerprint behavior, stop fingerprint checks, wait for
in-flight requests, and reconcile isolated accounts; the prior image does not
understand the new isolation markers and could reopen account scheduling. Use
the pre-upgrade backup and matching key only if data restoration is required.

#### Verified Helper deployment: 2027-01-01 (source 7e31b3f)

Helper source `7e31b3f03b34144b8c57355dc12e82ca75ed7e5f`, version `0.2.33`,
passed CI run `53069126528` and release publish run `53070649039`. Image
`ghcr.io/aaronyang0628/sub2api-helper:sha-7e31b3f03b34144b8c57355dc12e82ca75ed7e5f`
has OCI index digest
`sha256:64e629b804df71d9641b1176ad70a8cfda982e20055cd04a65956df16c08b22a`
and Linux amd64 manifest
`sha256:9cef1442307ae2d4e9140b6cf189d611be97cdbb32dcda3662d3e4eaa74ad10f`.
Since `e41d4f7`, source adds per-account fingerprint isolation policies and
dedicated-key repair, waits for the compatibility block in the browser test,
and shows heartbeat for enabled native scheduled tests. No SQL or schema
changes were made.

The protected pre-upgrade backup is
`/home/aaron/Ops/backups/sub2api-helper/20270101T020400Z/sub2api-helper-backup.tar.gz`
(directory mode `700`, files mode `600`). It contains a consistent SQLite
snapshot, present WAL/SHM, matching key, cache, and checksums. Archive integrity
and listing, payload and archive checksum validation, SQLite `quick_check`, and
`integrity_check` passed. Preflight at `02:04Z` found one unfinished group
campaign, zero running gallery jobs, and zero unfinished gallery rounds or runs.

GitOps commit `8ec642ab0a6b723e24726472eabccc417106e56a`, pushed at
`2027-01-01T10:08:34+08:00`, changed only the Helper image. Parent `ops-docs`
sync completed at `02:10:59Z`; child `sub2api` sync completed at `02:10:31Z`.
Both were `Synced/Healthy`; the chart remained `0.1.39`. At `02:14:08Z`, the
Helper target tag and digest matched, its Pod was Ready 1/1 with zero restarts,
and the `Recreate` Deployment retained the existing PVC mounted at `/data`.
Environment variable names and routes were intact. Internal and public Helper
health returned HTTP 200 with version `0.2.33`; main Sub2API internal and public
health also returned HTTP 200, and its Pod UID, image, and restart count were
unchanged. Public HTML root had two Helper markers; JSON root had none.

Existing schedules retain the pessimistic 95% threshold and do not enable paid
retests automatically; per-account policies can use an optimistic threshold.
Consecutive exceptions are counted. Before reverting GitOps commit
`8ec642ab0a6b723e24726472eabccc417106e56a` to `e41d4f7`, stop plans using new
policies or custom thresholds and wait for in-flight checks, since the old
image applies fixed 95% behavior. Preserve the PVC. SMTP and `users.read` were
unchanged; isolation alerts remain new-only, with no historical backfill.

#### Verified Helper deployment: 2027-01-01 (source 15254d9)

Helper source `15254d9b744ddf9439b8f298ff0d341f8274e8d6`, version `0.2.33`,
passed CI run `53137671883` and release publish run `53138873421`. Image
`ghcr.io/aaronyang0628/sub2api-helper:sha-15254d9b744ddf9439b8f298ff0d341f8274e8d6`
has OCI index digest
`sha256:acb118521601332fcd5762a96196c06561e2997ce07b608494f9e6940a6333b1`
and Linux amd64 manifest
`sha256:8b140138ef67d17c2c2457138c7b6ada02bfe0b7f373b1843c5193294575ed4d`.
The source removes the Helper's extra per-IP throttles from authenticated
fingerprint admin operations, reduces upstream reads, and improves handling of
upstream HTTP 429 responses. Generic pre-auth protection remains, and only one
fingerprint verification task can run at a time. No schema changes were made.

The protected pre-upgrade backup is
`/home/aaron/Ops/backups/sub2api-helper/20270101T134932Z` (directory mode
`700`, files mode `600`). It contains a consistent SQLite snapshot, present
WAL/SHM, matching `.key`, cache, and checksums. Archive listing, checksums,
SQLite `quick_check`, and `integrity_check` passed; no key content or hash was
recorded.

GitOps commit `da265d1e117b94fe0fff4dd72051aac2dc1da86e` changed only the Helper
image. Child `sub2api` sync completed at `14:25:16Z`; the Helper became Ready at
`14:26:32Z`; parent `ops-docs` sync completed at `14:27:48Z`. Both Applications
were `Synced/Healthy` on chart `0.1.39`. The Helper was Ready 1/1 with zero
restarts and its runtime digest matched the target. The `Recreate` Deployment,
environment variable names, routes, PVC UID
`6dd012fb-4986-4a4b-9b49-daf25dfbc2bc`, and `/data` mount were unchanged.
Internal and public Helper health returned HTTP 200 with version `0.2.33`.
Internal and public main Sub2API health returned HTTP 200; its Pod UID, image,
and restart count were unchanged. Public HTML root had two Helper markers and
JSON settings had none.

Preflight found one running gallery job, one running gallery run, one running
gallery round, and zero benchmarks. After rollout, all running counts were
zero; no individual job, run, or round outcome was checked, and campaign status
was not established. No SMTP, permissions, or other services changed. To roll
back, revert GitOps commit `da265d1e117b94fe0fff4dd72051aac2dc1da86e` and
preserve the existing PVC. No schema migration requires recovery.

### Admin MCP

The Ops Agent Pod runs a local MCP server `sub2api-admin` against the
cluster-local endpoint
`http://sub2api.application.svc.cluster.local:8080`. The Deployment
injects the API key from the dedicated runtime Secret
`application/sub2api-mcp` key `admin-api-key`. Provision the Secret
through `manifests/ops-agent/create-sub2api-mcp-secret.sh`; the value
never enters Git or `opencode.json`. The MCP only accepts the configured
cluster-local host, every authenticated GET runs through a reviewed route
allowlist, sensitive fields are recursively redacted, and no generic
authenticated write tool is exposed.

Enter the key only into the helper's silent interactive prompt. Never
place the key in shell arguments, chat, Git, OpenCode config, logs, or
command output.

#### Tools

Nine tools are registered:

| Tool | Purpose |
|---|---|
| `sub2api-admin_describe` | Capabilities and safety constraints |
| `sub2api-admin_health` | Anonymous check of `/health` through the configured internal cluster-local URL (`SUB2API_BASE_URL`), not the public host |
| `sub2api-admin_read` | One allowlisted authenticated GET route |
| `sub2api-admin_find_user` | Resolve exactly one user by normalized email |
| `sub2api-admin_preview_recharge` | Non-mutating preview of an additive credit |
| `sub2api-admin_recharge` | Additive credit with backend idempotency |
| `sub2api-admin_update_user_limits` | Per-user RPM and/or concurrency |
| `sub2api-admin_set_account_schedulable` | Enable or disable scheduling for an entire upstream account |
| `sub2api-admin_model_control_options` | Explain the available scheduling boundaries and rate-limit scopes |

The global OpenCode permission set denies every `sub2api-admin_*` tool.
The `72602-k3s-maintainer` agent allows the six read-only tools directly
and asks before `recharge`, `update_user_limits`, or
`set_account_schedulable`. Use the maintainer for any authenticated
mutation.

#### Recharge protocol

Recharge is additive USD-style internal credit only; `set` and `subtract`
operations are not exposed. Before every charge:

1. Collect an exact email and a positive amount.
2. Call `sub2api-admin_preview_recharge`. The server fuzzy-searches but
   accepts only one exact normalized email match.
3. Read back the matched email, the immutable user id, status, the current
   balance, the amount, and the expected balance; obtain explicit
   confirmation for that exact tuple.
4. Generate one stable `Idempotency-Key` of 16-128 URL-safe characters.
   Keep and reuse that key when the result is uncertain; never generate a
   fresh key for a retry.
5. Call `sub2api-admin_recharge` with `operation: add`, the exact email
   and id, the audit note, and the idempotency key.
6. Re-read the user and balance history; record the exact `verified` or
   `accepted_unverified` outcome. Never rewrite an unverified accepted
   response as success.

No account is recharged as part of installation. Do not recharge inactive
users unless the operator explicitly confirms the inactive status.

#### Limits and model availability

Sub2API v0.1.176 has no configurable per-model RPM. Operator scope:

- User RPM and concurrency via `sub2api-admin_update_user_limits`.
- Group RPM is set through the admin UI; this MCP does not expose it.
- `rate_multiplier` changes billing, not request rate.

For temporary model unavailability, call
`sub2api-admin_model_control_options` first and identify the model's
actual scheduling boundary:

- Dedicated account: `sub2api-admin_set_account_schedulable`
  toggles every model served by that account; roll back with the inverse
  value.
- Restricted channel: remove the exact model from the channel
  pricing/model list while `restrict_models=true`; preserve the previous
  payload for rollback. This MCP does not mutate channels, use the admin
  UI.
- Composite model: disable the exact composite route; preserve prior
  state. Use the admin UI.
- `models_list_config` only hides discovery. It does not block direct
  requests and must never be reported as a disable.

Scheduling changes affect new requests only. They do not cancel requests
or streams already in progress. If the model spans multiple accounts,
channels, or routes, enumerate and confirm every affected target before
mutation.

### Secret rotation

Sub2API supports only one Admin API Key. Generating or regenerating the
key in the admin UI immediately invalidates the previous key, so the MCP
will briefly fail to authenticate until the Ops Agent workload restarts
with the new value. Plan an expected maintenance window of one to two
restart cycles. Rotate in this exact order without intermediate pauses:

1. Generate the new key in the Sub2API admin UI and immediately enter it
   into the silent prompt of
   `manifests/ops-agent/create-sub2api-mcp-secret.sh`. Confirm the
   helper reports `application/sub2api-mcp keys=admin-api-key`.
2. Restart the managed workload so the new env var is injected:
   ```bash
   kubectl -n application rollout restart deployment/ops-agent
   kubectl -n application rollout status deployment/ops-agent --timeout=300s
   ```
3. Verify authenticated `GET /api/info` returns HTTP `200` and version
   `2.4.2`; `GET /api/mcp` reports `sub2api-admin` with
   `status.status=connected`; and `GET /api/config` carries the cluster-local
   `SUB2API_BASE_URL` in the `/workspace/.opencode/opencode.json` entry
   without the new key. Basic auth always uses username `opencode`; its fixed
   password is injected as `OPENCODE_PASSWORD` from Secret
   `opencode-basic-auth` key `password`.
4. Through `72602-k3s-maintainer`, run `sub2api-admin_read` against
   `/api/v1/admin/system/version`; the live application must respond
    `0.1.176`.

The upstream "generate key" action is itself the invalidation step; no
follow-up disable of the previous key is needed or supported.

Tests: `node --test .opencode/mcp/sub2api-admin/server.test.mjs` passes
three tests covering the allowlist, path-traversal rejection, and the
recharge idempotency path.

### GitOps Rollback

Restore the previous reviewed chart and image values with a new Git revert
commit, then let ArgoCD converge. To return the 2026-11-08 release to chart
`0.1.24`, revert its GitOps change and sync the parent and child Applications:

```bash
git -C /home/aaron/Ops/docs log --oneline -- manifests/sub2api-argocd.yaml
git -C /home/aaron/Ops/docs revert 4f15af66e6257beb6500347ee8ea2107bf379868
git -C /home/aaron/Ops/docs push origin HEAD:main

argocd app get ops-docs --hard-refresh
argocd app sync ops-docs --revision main
argocd app wait ops-docs --sync --health --timeout 300
argocd app sync sub2api
argocd app wait sub2api --sync --health --timeout 600
```

An image/chart rollback does not reverse a database change. If database
rollback is required, restore the pre-upgrade dump into an isolated database
and switch configuration deliberately through a reviewed Git change. Do not
use `kubectl rollout undo`; do not delete PVCs or Secrets as a rollback step.

### Troubleshooting

```bash
kubectl -n application logs deployment/sub2api --since=10m
kubectl -n application get events --sort-by=.lastTimestamp
kubectl -n application get endpointslice \
  -l kubernetes.io/service-name=sub2api -o yaml
argocd app get sub2api --hard-refresh
```

### 🛎️FAQ

{{% expand title="Admin proxy test reports the wrong egress country" %}}

Runtime observations below were verified on `2026-10-04`. Researched upstream
source builds the admin **Test proxy** URL from the stored proxy record, rather
than the Deployment's `HTTP_PROXY`, and does not translate port `17890` to
`7890`; deployed source parity was not established. Its built-in probes are
`http://ip-api.com/json/?lang=zh-CN` and
`http://api64.ipify.org?format=json`.

The admin proxy record `72602-clash` (ID `1`) was active as HTTP
`192.168.0.25:17890`.

If `ip-api.com` reports China while the Pod is reaching the proxy bridge, check
Clash rule precedence. The subscription's
`DOMAIN-SUFFIX,ip-api.com,DIRECT` rule sent that probe through CN host ISP
egress. Put this prefix rule in `/home/aaron/clashctl/resources/mixin.yaml`:

```yaml
rules:
  prefix:
    - DOMAIN-SUFFIX,ip-api.com,Ghelper
```

The mixin prefix takes priority over the subscribed DIRECT rule and survives
subscription refresh. Keep the existing `api64.ipify.org` DIRECT override
removed. The verified controller selection was `Ghelper` directly pinned to
`🇸🇬 新加坡07`; `profile.store-selected: true` preserves the selection across
the owning workflow restart.

After applying through the owning mixin merge/restart workflow, verify both
exact probe URLs from the Sub2API Pod through
`http://192.168.0.25:17890`. The verified responses were HTTP 200: ip-api
reported `status=success`, `countryCode=SG`; api64 returned valid IP JSON.
`https://ifconfig.co/country-iso` also returned HTTP 200 with `SG`. Sub2API
was Running/Ready with zero restarts and health `ok`; Argo CD was
Synced/Healthy on chart `0.1.20`. The proxy UI at
`https://clash.72602.space/ui/` returned HTTP 200. These are Pod-side
equivalent URL checks, not an admin **Test proxy** action: no approved tool for
its dedicated POST endpoint was available.

To roll back the mixin change, restore
`/home/aaron/clashctl/resources/mixin.yaml.before-ip-api-direct.20261004-074639`
and run the owning merge/restart workflow. If required, return the controller
selection to `🌐 全球智能` through its owning workflow.

{{% /expand %}}

{{% expand title="Settings API reports column settings.id does not exist" %}}

If `/api/v1/settings/public` or the admin settings API returns HTTP `500` and
the logs contain `pq: column settings.id does not exist`, Sub2API is connected
to a shared or legacy database with an incompatible `settings` table.

Confirm that the live Application and Secret reference the dedicated
`sub2api` database and user without printing the password:

```bash
kubectl -n argocd get application sub2api \
  -o jsonpath='{.spec.source.helm.values}'
kubectl -n application get secret sub2api-external-postgresql
kubectl -n application logs deployment/sub2api --since=10m
```

Keep `externalPostgresql.username` and `externalPostgresql.database` set to
`sub2api` in `manifests/sub2api-argocd.yaml`. Create or recover the dedicated
database first, then update the Secret through the approved secret-management
process and reconcile through ArgoCD. Do not point Sub2API at the `n8n`
database or patch the Deployment directly.

{{% /expand %}}

{{% expand title="Redis reports WRONGPASS" %}}

`WRONGPASS invalid username-password pair` means the password used by the
Sub2API Pod no longer matches the Redis Secret. The chart must continue to pin
the stable Secret and key:

```yaml
redis:
  auth:
    existingSecret: sub2api-redis
    existingSecretPasswordKey: redis-password
```

Verify references and workload state without reading the Secret value:

```bash
kubectl -n application get secret sub2api-redis
kubectl -n application get deployment sub2api \
  -o jsonpath='{range .spec.template.spec.containers[0].env[*]}{.name}{" <- "}{.valueFrom.secretKeyRef.name}{"/"}{.valueFrom.secretKeyRef.key}{"\n"}{end}'
kubectl -n application logs deployment/sub2api --since=10m
```

If rotation is required, update Redis and `application/sub2api-redis` as one
planned operation, then reconcile the Git-owned Application. Do not generate a
new password during a routine restart.

{{% /expand %}}
