# Deploy-and-verify pass 2 — prepared 2026-10-22

Builds on `VERIFY-PASS.md`. That pass rolled out `native-ops-20261022-r1` (storage pools, bridge edit/delete, profile editing, alert rules, custom templates, source-wide backup policy) but its **browser steps 3.1–3.13 were never run**. This pass ships three more features and then verifies everything in one sitting.

New since `native-ops-20261022-r1`: pool deletion (it was already in r1), local backup deletion (Backups + Dashboard), read-only identity audit (Dashboard + Backups + **Deploy**), and the read-only connection check (Dashboard only). Restore-in-place is deliberately not built.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `native-ops-20261022-r1@sha256:7066015a06756c68628fdb6e797496f3e6146978b8e7099fbab7015fa24eb06d` | `identity-audit-20261022-r1`, image ID `bef6ac084fd8` |
| Backups | `native-ops-20261022-r1@sha256:3e1b05dca0fa4368462b0d1040fc97cb57c8ca96882181f3d2ff9cd002aedcf7` | `identity-audit-20261022-r1`, image ID `8089cc7ab4da` |
| Deploy | `0.5.0-20261020-r1@sha256:e8f62dbed9f85418050e44aef0a4fd2f306d3943ed3829347568459c1cc93d1c` | `identity-audit-20261022-r1`, image ID `684fb80448eb` |

Smoke-tested locally: Dashboard serves `/workspace/` and answers 401 on the new identity, connection-check and backup-deletion routes; Backups imports the identity, deletion and policy routes and `server.js`; Deploy imports its new `routes/workspaceIdentity.js`. Tests: Dashboard 240, Backups 443, Deploy 75.

Live prerequisites checked read-only: Dashboard has `SSO_DEPLOY_SECRET`, `SSO_BACKUPS_SECRET`, `DEPLOY_URL`, `BACKUPS_URL` and `BACKUPS_STATUS_TOKEN` set; Deploy and Backups both have their `SSO_APP_ID` set. Without those, the identity audit would just report "not configured".

Caveats:
- Backups and Deploy images are built from **uncommitted** trees (Deploy's directory is entirely untracked). Commit them if you want the images reproducible from Git.
- Deploy is a plain Deployment in `anvilonix-deploy` (Recreate, 1 replica), not an Argo Application. Roll it with `kubectl set image`, like Dashboard. Backups remains an Argo Application with an image override.
- Each rollout signs users out of that app and briefly interrupts it. Deploy: check for an in-progress deployment first. Backups: check for a running export or restore, as last time.

## 1. Pre-flight

```bash
# Dashboard operations, Deploy deployments, Backups runs/restores must all be idle
kubectl -n anvilonix-dashboard exec deploy/anvilonix-dashboard -- node -e "const r=JSON.parse(require('fs').readFileSync('/data/operations.json','utf8'));console.log('active ops:',r.filter(j=>['queued','running'].includes(j.status)).length)"
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- node -e "const d=JSON.parse(require('fs').readFileSync('/app/data/backups.json','utf8'));console.log('running runs:',d.runs.filter(r=>r.status==='running').length,'active restores:',(d.restores||[]).filter(r=>['running','queued'].includes(r.status)).length)"
```

Expect 0 active ops, 0 active restores, and only the known stale `docker-host` run (id `cec7e6fc…`, 2026-10-02) among running runs.

## 2. Publish and roll out

`docker push` is refused (the daemon only trusts the old registry address); use `ctr`, as before:

```bash
TAG=identity-audit-20261022-r1
for a in anvilonix-dashboard anvilonix-backups anvilonix-deploy; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pin each by the digest printed. Roll out in this order, because the Dashboard features call routes in the other two:

1. **Backups** (Argo): replace `spec.source.kustomize.images[0]` on the `anvilonix-backups` Application with the new tag and digest, then `kubectl -n anvilonix-backups rollout status deploy/anvilonix-backups`. Before-state is saved at `/tmp/claude-1000/backups-app-before.json` only for the previous rollout; take a fresh copy first (`kubectl -n argocd get application anvilonix-backups -o json`).
2. **Deploy**: `kubectl -n anvilonix-deploy set image deploy/anvilonix-deploy app=192.168.1.174:5000/anvilonix-deploy:$TAG@<digest>` and `rollout status`. Before-state: `/tmp/claude-1000/deploy-deploy-before.json`.
3. **Dashboard**: `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Then update the pins in `deploy/k8s/kustomization.yaml`, `k8s/anvilonix-dashboard/`, `k8s/anvilonix-backups/deployment.yaml`, `k8s/anvilonix-deploy/kustomization.yaml` and `deploy/anvilonix-backups-argocd-override.json`. Nothing here pushes to GitLab.

Route smoke test (no credentials needed):

```bash
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- node -e "for (const p of ['workspace-identity/users','workspace-backup-deletion/preview']) fetch('http://127.0.0.1:8080/api/'+p,{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>console.log(p,r.status,await r.text()))"
kubectl -n anvilonix-deploy exec deploy/anvilonix-deploy -- node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8082)+'/api/workspace-identity/users',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>console.log('deploy identity',r.status,await r.text()))"
```

Read the message, not just the status. New Backups answers `Workspace authorization required`; the old Backups image also returns 401 but says `authentication required` for these two routes (checked against the live pod), so a bare 401 proves nothing. New Deploy answers 401 `Workspace authorization required`; old Deploy returns 404. `503` means shared sign-in is not configured in that app.

## 3. Verify (browser, signed in as you)

Do `VERIFY-PASS.md` steps 1–13 first; they are still owed. Then these. Same rules: read-only first, then disposable `anvilonix-verify-*` resources only.

**New, read-only**
14. Administration → **Identity audit** lists every Control user with Deploy and Backups columns. Expect your own account to match in both. A cell that says Unknown with "no local administrator role" is meaningful, not an error. Confirm no password hashes appear anywhere (view the response in the browser's network tab).
15. Administration → **Connection check** shows each Control connection with "One matching source". Anything else is a real registry mismatch to inspect, not a failure of this feature.

**New, reversible write**
16. Backup deletion: only on a backup you have a spare of. Pick a disposable instance (create `anvilonix-verify-bk`, take one on-demand backup, take a second), open Protection → Recovery points, **Delete local copy…** on one, read the review (other copies count, off-site records), type `instance/backup`, and confirm it disappears and the other remains. Then look at the Backups log for the `backup-deleted` line: `kubectl -n anvilonix-backups logs deploy/anvilonix-backups -c app | grep backup-deleted`. If it is the only copy, the review must demand the extra acknowledgement. Never use a production archive for this step.
17. Failure behavior: try deleting a backup while a backup run for that instance is active; expect a refusal.

## 4. Rollback

```bash
kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:native-ops-20261022-r1@sha256:7066015a06756c68628fdb6e797496f3e6146978b8e7099fbab7015fa24eb06d
kubectl -n anvilonix-deploy set image deploy/anvilonix-deploy app=192.168.1.174:5000/anvilonix-deploy:0.5.0-20261020-r1@sha256:e8f62dbed9f85418050e44aef0a4fd2f306d3943ed3829347568459c1cc93d1c
```

Backups: restore the previous `images[0]` on the Application (the `native-ops-20261022-r1` entry above). A deleted backup cannot be restored by rollback. Nothing else these features write is incompatible with the older images.

## 5. Not covered

Restore-in-place (needs a new Incus rename in Control, a relaxed Backups rule and a Dashboard flow; deliberately left), alert webhook editing, user provisioning and non-admin Dashboard roles, and the durable-worker/database item. No real restore or large VM backup is exercised by this pass.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations, 0 active restores, no safety lease, only the known stale `docker-host` run; Deploy had one idle `created` deployment. Pushed with `ctr`; every blob verified in the registry.

- Backups `identity-audit-20261022-r1@sha256:3a2092f193bbd21cb203f667c5111317ade174e2895650b02e5ee2b4ab784426`: Argo override replaced; Synced/Healthy; state intact (13 schedules, 103 runs, 2 targets); the identity and backup-deletion routes now answer `Workspace authorization required`.
- Deploy `identity-audit-20261022-r1@sha256:caf1a13e74b4b0f6b5638fecf70e91c630fd36ac79d454934ca6d93883574b41`: `kubectl set image`; 1/1 Running; deployment history kept; identity route answers 401 `Workspace authorization required` (the old image returned 404).
- Dashboard `identity-audit-20261022-r1@sha256:e7768868857f32400ba8a9c053a3baec515e80eac43886cc9a405bea37dc3e38`: `kubectl set image`; 1/1 Running; public `/workspace/` 200; the new routes return 401 unauthenticated.
- Pins updated in `deploy/k8s/kustomization.yaml` and `deploy/anvilonix-backups-argocd-override.json`; the same pins are in the working tree under `k8s/` (uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/backups-app-before2.json`, `/tmp/claude-1000/deploy-deploy-before.json`; previous images are in the table above.

Browser steps (`VERIFY-PASS.md` 3.1–3.13 and steps 14–17 here) are still to do, signed in as you.
