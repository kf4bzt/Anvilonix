# Deploy-and-verify pass 3 — prepared 2026-10-22

Dashboard only. Builds on `VERIFY-PASS.md` and `VERIFY-PASS-2.md`, whose **browser steps are still not run**. Backups, Deploy and Control need no change and are not touched.

New in this image beyond `identity-audit-20261022-r1`: alert webhook management (add, replace, remove, test), and the optional SQLite workspace store, which is **off** (no `WORKSPACE_STORE`), so it changes nothing at runtime.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `identity-audit-20261022-r1@sha256:e7768868857f32400ba8a9c053a3baec515e80eac43886cc9a405bea37dc3e38` | `webhook-20261022-r1`, image ID `fe186a969044`, built from a clean tree |

Smoke-tested locally: `/workspace/` and the new `alert-rules-ui.js` (contains the webhook controls) are served; the alert-config and webhook routes answer 401 without a session; no `workspace.db` is created, confirming the SQLite store stays dormant. Tests: 244 pass, 3 SQLite tests skipped on this machine's Node 20 (they pass on Node 22).

Live prerequisites checked read-only: Control has `BACKUP_SECRET` set (webhook secrets are stored encrypted with it; without it Control answers 501 when you save an auth value), `WORKSPACE_STORE` is unset on Dashboard, and there are no active Dashboard operations.

Do **not** set `WORKSPACE_STORE=sqlite` in this pass: the nightly `anvilonix-state-backups` validator rejects `workspace.db` (see `docs/workspace-store.md` for the prerequisites).

## 1. Publish and roll out

```bash
TAG=webhook-20261022-r1
docker save 192.168.1.174:5000/anvilonix-dashboard:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/anvilonix-dashboard:$TAG
curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/anvilonix-dashboard/manifests/$TAG | grep -i docker-content-digest
```

Then, with that digest, and only when no Dashboard operation is running (pre-flight: `operations.json` has no queued/running rows):

```bash
kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>
kubectl -n anvilonix-dashboard rollout status deploy/anvilonix-dashboard
```

Update the pin in `deploy/k8s/kustomization.yaml` (and `k8s/anvilonix-dashboard/kustomization.yaml` in the working tree). The rollout signs everyone out and briefly interrupts Dashboard (single replica, Recreate). Nothing is pushed to GitLab.

Rollback: `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:identity-audit-20261022-r1@sha256:e7768868857f32400ba8a9c053a3baec515e80eac43886cc9a405bea37dc3e38`. The webhook stays configured in Control either way; the older image shows only its host.

## 2. Verify

Run `VERIFY-PASS.md` steps 1–13 and `VERIFY-PASS-2.md` steps 14–17 first. Then:

18. Monitoring → Alert rules → Notifications shows the current webhook as `host (format, auth header NAME)` with Edit and Send test; the URL path and any token do not appear anywhere on the page or in the network response.
19. **Send test** delivers a labelled test alert to the real destination (it does send a message; warn whoever watches that channel). A bad destination should report Control's reason, not a generic failure.
20. Edit the webhook but change only the format (host unchanged, URL left blank, auth value left blank): type the host to confirm. Send test again; it must still authenticate, proving the stored secret was kept.
21. Destination change: only with a disposable receiver (for example a free request-bin or a local `nc -l`). Save a different host **without** an auth value and confirm the save says the stored auth value was removed, then re-enter your real webhook and re-add its secret. This deliberately drops the secret, so have the real URL and token ready first.
22. Negative checks: a URL with `user:pass@`, an `ftp://` URL, and an auth header named `Host` are all refused before anything is saved.
23. Remove webhook, with the wrong host typed (refused) and then the right one, only if you are prepared to re-add it; otherwise skip.

## 3. Not covered

Restore-in-place, destination credential management, user provisioning and non-admin Dashboard roles, unified credentials beyond the read-only check, and enabling the SQLite store.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations. Pushed with `ctr`; all 13 blobs verified in the registry.

- Dashboard `webhook-20261022-r1@sha256:48238f8262afc0a25b710cec33ab8d43b02fd1c4e71e52b80ef949334dc993aa`: `kubectl set image`; 1/1 Running; public `/workspace/` 200, the served `alert-rules-ui.js` contains the webhook controls, the alert-config and webhook routes return 401 unauthenticated; no `workspace.db` created (SQLite store still off).
- Pin updated in `deploy/k8s/kustomization.yaml` (the same pin is in the working-tree `k8s/anvilonix-dashboard/`, uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/dashboard-deploy-before3.json`; previous image is in the table above.

Browser steps (`VERIFY-PASS.md` 3.1–3.13, `VERIFY-PASS-2.md` 14–17, and 18–23 here) are still to do, signed in as you.
