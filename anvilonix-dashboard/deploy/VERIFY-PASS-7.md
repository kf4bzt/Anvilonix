# Deploy-and-verify pass 7 — prepared 2026-10-22

Adds **account provisioning in Deploy and Backups** (Identity audit → Provision…). Three services change: Dashboard, Backups and **Deploy** (Deploy was last rolled out with the identity audit). Control is untouched. The browser steps of passes 1–6 are **still not run** (`VERIFY-PASS.md` 3.1–3.13, `-2` 14–17, `-3` 18–23, `-4` 24–30, `-5` 31–36, `-6` 37–45). Read `docs/account-provisioning.md` first.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `destinations-20261022-r1@sha256:19e4dbd4ab130851d7411b182a7d6053da63d70749613181117e38d7752959ac` | `accounts-20261022-r1`, image ID `c6733b912d4c` (clean tree) |
| Backups | `destinations-20261022-r1@sha256:286effdc6740b1b0f4a8698569b18ae70fc0e7ea7a8f5dc494b0c9a408876eff` | `accounts-20261022-r1`, image ID `af51f5b2568a` |
| Deploy | `identity-audit-20261022-r1@sha256:caf1a13e74b4b0f6b5638fecf70e91c630fd36ac79d454934ca6d93883574b41` | `accounts-20261022-r1`, image ID `ed19eb680a19` |

Checked by hashing every code file in the live pods against the local trees: Backups differs from live only in `server.js` (plus the new `routes/workspaceAccounts.js`); Deploy differs only in `lib/userStore.js` and `server.js` (plus the new `routes/workspaceAccounts.js`). Nothing else pending in those trees ships. Smoke-tested locally: both new routes and Deploy's `setRole` load; Dashboard serves the Provision dialog and answers 401 on the new route. Tests: Dashboard 258 (3 SQLite tests skipped on Node 20), Backups 451, Deploy 78. The dialog has not been exercised in a browser.

Live state at preparation: Deploy has local accounts `admin:admin` and `kf4bzt:admin`, Backups has `kf4bzt:admin`, one idle Deploy deployment, no active Dashboard operations. Provisioning needs **your own username to be a local administrator in the target app**; `kf4bzt` is in both.

## Read this before verifying: leftover accounts

Dashboard can **create** accounts and **align roles** in Deploy and Backups, but it cannot delete them, and Deploy has no account-deletion feature at all. A disposable test account created in step 49 would therefore stay behind. It is single-sign-on only (random, discarded password) and a viewer, so it is low risk, but plan for it: either provision an account you genuinely want (recommended), or accept one leftover `anvilonix-verify-viewer` in Deploy and Backups. Backups can delete it from its own Users screen; for Deploy it means editing `/app/data/users.json` in the pod by hand. Do not do that casually.

## 1. Publish and roll out

```bash
TAG=accounts-20261022-r1
for a in anvilonix-backups anvilonix-deploy anvilonix-dashboard; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pre-flight: Dashboard `operations.json` has no queued/running rows; Backups has no running export or restore and no safety lease (only the stale `docker-host` record); Deploy has no deployment in progress. Roll out in this order:

1. **Backups (Argo):** save the Application (`kubectl -n argocd get application anvilonix-backups -o json`), replace `spec.source.kustomize.images[0]` with the new tag and digest (keep the patches), wait for Synced/Healthy; state counts stay 13 schedules, 103 runs, 2 targets.
2. **Deploy:** `kubectl -n anvilonix-deploy set image deploy/anvilonix-deploy app=192.168.1.174:5000/anvilonix-deploy:$TAG@<digest>` and `rollout status`; its deployment history (one `created` record) and `users.json` must be unchanged.
3. **Dashboard:** `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Update the repo pins afterwards. Nothing is pushed to GitLab. Each rollout signs users out of that app and briefly interrupts it.

Old versus new: an unauthenticated request cannot tell them apart (old Backups and Deploy answer unknown paths with 401 or 404 depending on the app). Use the file checks:

```bash
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- ls /app/routes/workspaceAccounts.js
kubectl -n anvilonix-deploy  exec deploy/anvilonix-deploy  -c app -- ls /app/routes/workspaceAccounts.js
kubectl -n anvilonix-deploy  exec deploy/anvilonix-deploy  -c app -- grep -c setRole /app/lib/userStore.js
```

Rollback: re-set the previous images (Backups via its Argo override; Deploy and Dashboard via `set image`). Accounts already created stay in each app's user file and keep working.

## 2. Verify

Run the earlier passes' steps first. Then:

46. Administration → **Identity audit**: rows where Deploy or Backups says "No account" or "Role X" show a **Provision…** button; rows that already match show none. Nothing has changed yet.
47. Open **Provision…** for a user the audit flags. The dialog lists exactly what it will do per app (create account, or change role A → B), states that the role comes from Control and cannot be edited, and warns when the role is admin. Submitting needs the exact username; a wrong name is refused, and so is unticking every app.
48. Provision one real user you actually want in an app. Expected: "account created" (or "role updated") per app, the audit now shows "Matches", and that user can use the app's **launch tile** (workspace sign-in) without a password. Direct login with a password is not possible until an administrator sets one in that app.
49. Optional disposable test, see the leftover-accounts note above: create `anvilonix-verify-viewer` with the **viewer** role in Administration → Users, provision it to Backups only, confirm "account created", the audit shows Matches for Backups and "No account" for Deploy, then delete the account from Backups' own Users screen and from Control.
50. Audit trail: `kubectl -n anvilonix-backups logs deploy/anvilonix-backups -c app | grep account-` shows `account-created` with your username as the actor and the new username and role, and **no password or hash**. Same for Deploy.
51. Role alignment: after changing a user's role in Control (use a disposable user, not an administrator), Provision again; expected "role updated" in the app, and the audit shows Matches. The guards against changing your own role and demoting an app's last local administrator are covered by automated tests; do not try to exercise them on live administrator accounts.
52. From a non-administrator Dashboard session (pass 4), `fetch('/api/workspace/identity/provision',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})` returns **403**.

## 3. Not covered

Deleting or disabling accounts in Deploy or Backups, setting their passwords, a different role per app, the SQLite store, and unified credentials beyond the read-only check.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations, no active restores, no safety lease, only the known stale `docker-host` run, one idle Deploy deployment. Pushed with `ctr`; every blob verified in the registry.

- Backups `accounts-20261022-r1@sha256:89a2d7c791422ca415e5156b8b9c608b2582153139e7b2abb1be6ccf6b8b7f94` (Argo override replaced): Synced/Healthy, 1/1 Running; `routes/workspaceAccounts.js` present; state intact (13 schedules, 103 runs, 2 targets, account `kf4bzt:admin`); the route answers 401 `Workspace authorization required`.
- Deploy `accounts-20261022-r1@sha256:f211b8d8c8fc023e043740145ae87f3e96d2b383309698fc6dc2a4375df61ed9` (`kubectl set image`): 1/1 Running; the route file and `setRole` are present; accounts (`admin:admin`, `kf4bzt:admin`) and the one deployment record unchanged; the route answers 401 `Workspace authorization required`; public Deploy and Backups both 200.
- Dashboard `accounts-20261022-r1@sha256:b62ada9f1f7dd6df5f0b54e5c0689450b87a410f6eef1da831d1da5ff91e6e7a` (`kubectl set image`): 1/1 Running; three public probes of `/workspace/` and `/healthz` all 200; the served `native-ui.js` contains the Provision dialog; the provision route returns 401 unauthenticated; `/data` still holds only the JSON files.
- Pins updated in `deploy/k8s/kustomization.yaml` and `deploy/anvilonix-backups-argocd-override.json`; the same pins are in the working-tree `k8s/` files (uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/backups-app-before7.json`, `/tmp/claude-1000/deploy-deploy-before7.json`, `/tmp/claude-1000/dashboard-deploy-before7.json`.

Browser steps (passes 1–6 and 46–52 here) are still to do, signed in as you. Remember that provisioned accounts cannot be removed from Dashboard.
