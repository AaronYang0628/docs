---
name: uptime-kuma-72602-operations
description: Use for Uptime Kuma and the standalone rillmesh.72602.space dashboard, its uptime-traffic Node.js API, independent RillMesh login, monitors, notifications and persistence.
---

# Uptime Kuma 72602 Operations

Operate the Uptime Kuma resources in namespace `monitor`. The manifests live
in `manifests/uptimekuma/` and are applied directly; there is no Uptime Kuma
ArgoCD Application. Uptime Kuma is a monitoring consumer, so check the target
endpoint before changing a monitor.

## Fixed scope

- Namespace: `monitor`.
- Public entrypoint: `https://uptime.72602.space`.
- Monitor definitions and notification state are persistent application data; do not recreate them casually.

## Routine path

1. Read Deployment/Pod/service, Ingress/certificate, PVC, public login route, and recent monitor errors.
2. Test the affected target directly, including canonical HTTPS path and redirects, before editing a monitor.
3. Use the UI for application-owned monitor changes unless a reviewed Git source explicitly owns them; do not assume Homepage and Uptime Kuma share configuration.
4. Verify the target response, monitor state, notification path, Pod readiness, and PVC binding.

Apply only the reviewed manifests. Do not apply or recreate the PVC as part
of routine monitor or dashboard changes.

## Token Traffic dashboard

Read `content/Installation/Monitor/UptimeKuma/_index.md` in docs for Kuma and
the shared Ingress. For Traffic, first switch to `~/Ops/rillmesh` on
`72602-minipc` and read `AGENTS.md` and `scripts/token-traffic/README.md`.
For visual-only changes use `docs/ui-handoff.md` in RillMesh; no live access is needed.
The independent `monitor/rillmesh` Ingress at `https://rillmesh.72602.space/`
routes to `monitor/uptime-traffic:8080`. Its source is RillMesh's
`manifests/uptimekuma/rillmesh-ingress.yaml`. Keep the existing Kuma `/traffic/`
route and navigation script as shortcuts only. `/` serves its own login
form (200); anonymous `/dispatch.json`, `/dns.json` and `/release.json`
return 401. `monitor/rillmesh-auth` supplies `username` and `password` via
Secret references to the administrator login. Follow the private panel
README for creation or approved rotation; never log credentials or cookies.
Sessions last up to 24 hours in memory; logout or Pod restart revokes them.
The separate Pod runs `node /opt/traffic/observer.cjs` from the generated
`uptime-traffic` ConfigMap and reads host snapshots. For the host collectors, control sockets or gateway
path use `token-fleet-72602-operations` and the private fleet runbook.

For an authorized panel release from the RillMesh root (not docs),
compare `kubectl -n monitor diff --server-side -k scripts/token-traffic/`,
run `kubectl -n monitor apply --server-side -k scripts/token-traffic/`
(client-side annotations exceed 256 KiB) and restart `deployment/uptime-traffic`.
`manifests/uptimekuma/traffic.yaml` owns the Deployment and Service. Changing
`nav.js` also requires restarting Kuma because of its `subPath`. Verify the
rollout, local login page and JSON 401, then authenticated data and logout.
Rollback requires the previous ConfigMap contents and a fresh rollout.
Do not change DNS or drain workers to test a page release.

## Mutation and rollback

Before changing monitors, notification credentials, storage, or version,
state target, current value, proposed value, blast radius, and rollback. Use
the application's export/backup for monitor-data rollback and Git for
deployment rollback. Never print notification tokens or passwords.
