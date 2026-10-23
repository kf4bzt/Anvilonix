# Deploy-and-verify pass 10 — prepared 2026-10-22

Delivers the three fixes from the security review (`docs/security-review.md`) to Dashboard, Backups and Deploy. No new features. Control and Monitoring are deliberately **not** rolled: their only change is the same one-line sign-in hardening, which is defense in depth, and rolling Control interrupts consoles and graphical sessions. They pick it up the next time they are rebuilt for any reason.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `reconcile-20261022-r1@sha256:194fab48974c2cb8abc25408053e3b440171d70524f39414bc9ed231282a1741` | `hardening-20261022-r1`, image ID `bf355022e59f` (clean tree) |
| Backups | `account-admin-20261022-r1@sha256:f56cc19d4379489c0bba74a51d06dbcaac74349e7489affb29362ae8cdf6792a` | `hardening-20261022-r1`, image ID `70f8ade586ca` |
| Deploy | `account-admin-20261022-r1@sha256:428a6f83156f319a0d451ff6de2fe4f4819b630d98d3b737ef7e84a4b628c5e0` | `hardening-20261022-r1`, image ID `d88e30e79022` |

Checked by hashing every code file in the live pods against the local trees: Backups differs from live only in `routes/workspaceTargets.js` and `sso-client.js`; Deploy only in `sso-client.js`. Nothing else pending ships. Smoke-tested in the built images: a normal sign-in code still logs a user in (HTTP 302, session established) while a scoped code is refused (502, no session), in both Backups and Deploy; an anonymous 100 KB POST to the template review route gets 413 from Dashboard. Tests: Dashboard 272 (3 SQLite tests skipped on Node 20), Backups 454, Deploy 80.

The one regression risk is **interactive workspace sign-in**, because the sign-in client changed in Backups and Deploy. Step 64 checks it first.

## 1. Publish and roll out

```bash
TAG=hardening-20261022-r1
for a in anvilonix-backups anvilonix-deploy anvilonix-dashboard; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pre-flight: Dashboard `operations.json` has no queued/running rows; Backups has no running export or restore and no safety lease (only the stale `docker-host` record); Deploy has no deployment in progress. Order:

1. **Backups (Argo):** save the Application, replace `spec.source.kustomize.images[0]` with the new tag and digest (keep the patches), wait for Synced/Healthy; state counts stay 13 schedules, 103 runs, 2 targets and accounts `kf4bzt`, `jason`.
2. **Deploy:** `kubectl -n anvilonix-deploy set image deploy/anvilonix-deploy app=192.168.1.174:5000/anvilonix-deploy:$TAG@<digest>` and `rollout status`; its three accounts and one deployment record unchanged.
3. **Dashboard:** `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Update the repo pins. Nothing is pushed to GitLab. Each rollout signs users out and briefly interrupts that app. Old versus new, by file content (an unauthenticated request cannot tell):

```bash
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- grep -c "identity.scope!==undefined" /app/sso-client.js
kubectl -n anvilonix-deploy  exec deploy/anvilonix-deploy  -c app -- grep -c "identity.scope!==undefined" /app/sso-client.js
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- grep -c pickSecret /app/routes/workspaceTargets.js
```

Each must print a number above 0. Rollback: re-set the previous images; none of the fixes writes data.

## 2. Verify

64. **Workspace sign-in still works (the regression check).** From Dashboard, click the **Deploy** tile and the **Backups** tile in a fresh private window after signing in to Dashboard. Each must land you signed in without asking for that app's password, as before. If either fails with "Workspace sign-in could not be completed", roll that app back and tell me: it means the sign-in client change broke the normal path.
65. **Scoped actions still work.** Identity audit still loads (it uses scoped codes), a Backup destination **Test** still reports reachable, and the Policy dialog still opens. These prove scoped codes keep working on the server-to-server routes.
66. **Anonymous body limit.** Without signing in:

```bash
python3 -c "import json;print(json.dumps({'x':'a'*100000}))" > /tmp/big.json
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' --data-binary @/tmp/big.json https://dashboard.timsseclab.com/api/workspace/templates/preview
```

It returns **413**. Before the rollout it returns 401, because the oversized body was accepted and only then refused. Signed in, importing a template with a large cloud-init (step 7 of the first pass) still works.
67. **Destination credentials.** Add or edit an S3 destination with both key fields filled in and no session token (the form offers none): it saves and **Test** succeeds. This exercises the narrowed secret handling.

## 3. Not covered

Control and Monitoring (same sign-in hardening, not rolled), the four moderate Backups dependency findings (breaking upgrade, left for a deliberate change), and everything in `deploy/VERIFY-ALL.md` that is still outstanding.
