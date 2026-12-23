---
name: magpie-72602-operations
description: Use for the 72602 Magpie web gateway managed by ops-docs, including its protected Ingress, NGINX proxy and credential handling.
---

# Magpie Public Web Gateway Operations

Operate the password-protected public route to the Magpie web UI running on
`72602-minipc`.

## Fixed ownership

- GitOps source: `manifests/magpie` in the docs repository, included by the
  `ops-docs` Argo CD Application.
- Kubernetes namespace: `magpie`.
- Public hostname: `magpie.72602.space`, A record to `47.110.67.161`.
- Ingress class and certificate issuer: `nginx` and `lets-encrypt`.
- The NGINX proxy connects to `192.168.0.25:3430`, which is reachable from
  the cluster.
- NGINX Basic Auth protects all public application paths. The `magpie-auth`
  Secret contains only the bcrypt password hash. `magpie-upstream` contains
  the Magpie web key.

## Routine path

1. Check `ops-docs` sync and health, then inspect the `magpie` Ingress,
   Services, EndpointSlices, Deployment, Certificate, and Pod health.
2. Confirm the upstream address is `192.168.0.25:3430` and remains reachable
   from the cluster.
3. Verify the HTTPS route prompts for authentication, rejects unauthenticated
   requests, and loads the UI after successful sign-in. Never print the
   `magpie-auth` or `magpie-upstream` Secret contents.
4. Change Kubernetes resources in `manifests/magpie` and let Argo CD converge.
   Roll back Git-owned resources with a reviewed Git revert.
5. Set or rotate credentials on `72602-minipc` with
   `python3 scripts/magpie/set-credentials.py --key-file <private-key-file>`.
   The script prompts without echo, hashes the password with bcrypt, reads the
   key without printing it, and updates both Kubernetes Secrets without
   writing secret material into Git.

The public proxy injects the Magpie key only into its upstream Cookie header
and suppresses upstream `Set-Cookie` responses. Keep both behaviors in place:
Magpie's own sign-in cookie contains its web key.

## Rollback

Revert the GitOps change to remove the route and proxy. Keep the private
Magpie process and its local-only access under the machine owner's control.
Never commit passwords, bcrypt hashes, Magpie keys, or generated Secret YAML.
