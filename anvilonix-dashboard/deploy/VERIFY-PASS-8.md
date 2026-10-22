# Deploy-and-verify pass 8 — prepared 2026-10-22

Adds **password resets and account deletion** for Deploy and Backups (Identity audit → Manage). Same three services as pass 7: Dashboard, Backups, Deploy; Control untouched. Browser steps of earlier passes may be partly done: **`VERIFY-PASS.md` 3.1–3.13 and passes 2–6 are still not recorded as run**, and pass 7 (46–52) appears to have been started (see below). Read `docs/account-provisioning.md` (the new section at the end) first.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `accounts-20261022-r1@sha256:b62ada9f1f7dd6df5f0b54e5c0689450b87a410f6eef1da831d1da5ff91e6e7a` | `account-admin-20261022-r1`, image ID `8ea8f81729df` (clean tree) |
| Backups | `accounts-20261022-r1@sha256:89a2d7c791422ca415e5156b8b9c608b2582153139e7b2abb1be6ccf6b8b7f94` | `account-admin-20261022-r1`, image ID `b85d6d0c8af9` |
| Deploy | `accounts-20261022-r1@sha256:f211b8d8c8fc023e043740145ae87f3e96d2b383309698fc6dc2a4375df61ed9` | `account-admin-20261022-r1`, image ID `3b8f9ddf615a` |

Checked by hashing every code file in the live pods against the local trees: Backups differs from live only in `routes/workspaceAccounts.js`; Deploy only in `routes/workspaceAccounts.js` and `lib/userStore.js` (new `setPassword`, `removeUser`). Nothing else pending ships. Smoke-tested locally: the Backups route loads; in the Deploy image the store's `setPassword` really changes the hash (old password stops verifying) and `removeUser` removes the account; Dashboard serves the Manage dialogs and answers 401 on the new `account` route. Tests: Dashboard 259 (3 SQLite tests skipped on Node 20), Backups 453, Deploy 80. Not exercised in a browser.

Live accounts at preparation: Deploy `admin:admin`, `kf4bzt:admin`, `jason:admin`; Backups `kf4bzt:admin`, `jason:admin`. `jason` did not exist when pass 7 was rolled out (Deploy had only `admin` and `kf4bzt`, Backups only `kf4bzt`), so it was created afterwards, consistent with someone running pass-7 provisioning for a real user with the admin role. Nothing here touches it unless you choose to. No active Dashboard operations at preparation time.

## Read before verifying

- **Do not delete or reset the accounts the system relies on.** `kf4bzt` is your administrator in both apps. Deploy's local account **`admin` is the account Dashboard itself logs in with** to read Deploy (`DEPLOY_USERNAME=admin` in the Dashboard pod). Resetting its password in Deploy, or deleting it, breaks Dashboard's Deploy data (deployments, readiness) until Dashboard's stored `DEPLOY_PASSWORD` is changed to match. Treat it as a service account: do not use Manage on it. Control's admin and `jason` are not service accounts but are real people's logins; leave them alone too.
- Password resets do **not** end a user's open sessions, and a reset gives that user direct login in that app. Deleting makes the account unusable for both direct and workspace sign-in until you provision it again. In Deploy, sessions are tied to the username, so a deleted-then-recreated username can reuse an older cookie until it expires.

## 1. Publish and roll out

```bash
TAG=account-admin-20261022-r1
for a in anvilonix-backups anvilonix-deploy anvilonix-dashboard; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pre-flight: Dashboard `operations.json` has no queued/running rows; Backups has no running export or restore and no safety lease (only the stale `docker-host` record); Deploy has no deployment in progress. Order:

1. **Backups (Argo):** save the Application, replace `spec.source.kustomize.images[0]` with the new tag and digest (keep the patches), wait for Synced/Healthy; state counts stay 13 schedules, 103 runs, 2 targets and its accounts unchanged.
2. **Deploy:** `kubectl -n anvilonix-deploy set image deploy/anvilonix-deploy app=192.168.1.174:5000/anvilonix-deploy:$TAG@<digest>` and `rollout status`; `users.json` (three accounts) and the deployment record unchanged.
3. **Dashboard:** `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Update the repo pins. Nothing is pushed to GitLab. Each rollout signs users out and briefly interrupts that app. Old versus new needs a file check, since unauthenticated requests cannot tell them apart:

```bash
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- grep -c "set-password" /app/routes/workspaceAccounts.js
kubectl -n anvilonix-deploy  exec deploy/anvilonix-deploy  -c app -- grep -c "removeUser" /app/lib/userStore.js
```

Both must print a number above 0 on the new images. Rollback: re-set the previous images; accounts deleted in the meantime stay deleted, and passwords reset in the meantime stay reset.

## 2. Verify (use disposable accounts only)

Create a disposable Control user `anvilonix-verify-acct` (viewer) in Administration → Users, then provision it to **both** apps from the Identity audit (pass 7, step 47). Then:

53. In the audit, that user's Deploy and Backups cells show **Manage**; so do accounts listed under "Accounts with no Control user". Your own account shows Manage too.
54. **Set password…** on `anvilonix-verify-acct` in Backups: a short password and a wrong confirmation name are refused; a 12+ character one succeeds. Then sign in **directly** to Backups with that username and password: it must work. The audit still shows Matches. A direct login with the old, discarded password is impossible anyway; do not guess at it.
55. Same for Deploy, and confirm the Deploy login. Check the logs: `kubectl -n anvilonix-backups logs deploy/anvilonix-backups -c app | grep account-` shows `account-password-reset` with you as the actor and **no password**; same in Deploy.
56. **Delete account…** on `anvilonix-verify-acct` in Backups with the wrong name (refused), then the right one. The audit then shows "No account" for Backups. A direct login there fails, and the workspace tile no longer signs the user in. Repeat for Deploy. Check `account-deleted` lines in both logs. This also clears the leftover-account problem noted in pass 7.
57. Delete the disposable user in Control (Administration → Users).
58. Guards: try **Delete account…** on **your own** account (`kf4bzt`) in Backups: refused by the app. Do not try it on `admin` (Dashboard's service login to Deploy) or `jason`. From a non-administrator Dashboard session (pass 4), `fetch('/api/workspace/identity/account',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})` returns **403**.

## 3. Not covered

Per-app roles that differ from Control, disabling instead of deleting, a single shared user directory, the SQLite store, and unified credentials beyond the read-only check.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations, no active restores, no safety lease, only the known stale `docker-host` run, one idle Deploy deployment. Pushed with `ctr`; every blob verified in the registry.

- Backups `account-admin-20261022-r1@sha256:f56cc19d4379489c0bba74a51d06dbcaac74349e7489affb29362ae8cdf6792a` (Argo override replaced): Synced/Healthy, 1/1 Running; `set-password` present in the route; state intact (13 schedules, 103 runs, 2 targets; accounts `kf4bzt:admin`, `jason:admin`); the delete route answers 401 `Workspace authorization required`.
- Deploy `account-admin-20261022-r1@sha256:428a6f83156f319a0d451ff6de2fe4f4819b630d98d3b737ef7e84a4b628c5e0` (`kubectl set image`): 1/1 Running; `removeUser` present; accounts (`admin:admin`, `kf4bzt:admin`, `jason:admin`) and the one deployment record unchanged; the delete route answers 401 `Workspace authorization required`; public Deploy and Backups both 200.
- Dashboard `account-admin-20261022-r1@sha256:7c7f3c5025f922fe574070668ec9f917741b265528fed81e939df6e5cd1907e5` (`kubectl set image`): 1/1 Running; three public probes of `/workspace/` and `/healthz` all 200; the served `native-ui.js` contains the Manage dialogs; the account route returns 401 unauthenticated; `/data` still holds only the JSON files.
- Pins updated in `deploy/k8s/kustomization.yaml` and `deploy/anvilonix-backups-argocd-override.json`; the same pins are in the working-tree `k8s/` files (uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/backups-app-before8.json`, `/tmp/claude-1000/deploy-deploy-before8.json`, `/tmp/claude-1000/dashboard-deploy-before8.json`.

Browser steps (steps 53–58 here, plus any earlier ones still open) are to do, signed in as you. Do not use Manage on Deploy's `admin` account: Dashboard logs in to Deploy as it.
