# Deploy-and-verify pass 5 — prepared 2026-10-22

Adds **restore in place** (rename-aside). Unlike passes 2–4 this one touches **three** services, including Incus Control, which no earlier pass in this series rolled out. Browser steps from passes 1–4 are **still not run** (`VERIFY-PASS.md` 3.1–3.13, `-2` 14–17, `-3` 18–23, `-4` 24–30).

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Control | `alert-accounting-20261016-r1@sha256:d27f43add7ce5f17749179ee76d038c792637691881cdea5afd214dff5fabd6c` (Argo override) | `restore-inplace-20261022-r1`, image ID `8570880c775e` |
| Backups | `identity-audit-20261022-r1@sha256:3a2092f193bbd21cb203f667c5111317ade174e2895650b02e5ee2b4ab784426` | `restore-inplace-20261022-r1`, image ID `25d3269debf8` |
| Dashboard | `readonly-20261022-r1@sha256:a3ff5240bdb77e41bd87a8dfb5930dce69ed507f9f6a0b198c2a4168dab2315c` | `restore-inplace-20261022-r1`, image ID `e8fc086fedb0` (clean tree) |

**Checked, because both Control and Backups are built from working trees with other uncommitted work:** I hashed every code file in the live Control and Backups pods against the local trees. Control differs from the live image in exactly two files (`lib/incusClient.js`, `server.js`) plus the new `routes/instanceRename.js`; Backups differs in exactly one file (`routes/workspaceRecovery.js`). So these images ship only the restore-in-place changes, nothing else pending in those trees. (Dashboard data and `config.json` were excluded from the comparison.)

Smoke-tested locally: Control's image loads the new route and its client has `renameInstance`; Backups' recovery route loads with the relaxed name rule; Dashboard serves the new dialog and answers 401 on the new rename route. Tests: Control 1,464, Backups 443, Dashboard 256 (3 SQLite tests skipped on Node 20). The restore-in-place dialog has **not** been exercised in a browser.

Pre-flight at preparation: no active Dashboard operations; Control's `operations.json` is empty; Backups still has only the known stale `docker-host` run record and no active restores.

## Order matters

Control first, then Backups, then Dashboard. The Dashboard dialog calls the Control rename route; with an old Control the rename step fails cleanly (404) before anything changes, and an old Backups still rejects a same-name restore. Each rollout signs users out of that service and briefly interrupts it (single replica, Recreate). Do it when nothing is running: Control also holds the console and graphical sessions.

## 1. Publish

```bash
TAG=restore-inplace-20261022-r1
for a in incus-control anvilonix-backups anvilonix-dashboard; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pin each by its printed digest.

## 2. Roll out

1. **Control (Argo):** `kubectl -n argocd get application incus-control -o json > before.json` first (a copy is already at `/tmp/claude-1000/control-app-before.json`), then replace `spec.source.kustomize.images[0]` with `192.168.1.174:5000/incus-control=192.168.1.174:5000/incus-control:restore-inplace-20261022-r1@<digest>` (keep the existing patches), refresh, and wait for Synced/Healthy and `rollout status`. Check `kubectl -n incus-control exec deploy/incus-control -- ls /app/routes/instanceRename.js` and that the existing console and alerts still work.
2. **Backups (Argo):** same pattern on `anvilonix-backups`; confirm Synced/Healthy and that the state counts (13 schedules, 103 runs, 2 targets, as before) are unchanged.
3. **Dashboard:** `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Update the pins in the repo copies (`k8s/incus-control/`, `k8s/anvilonix-backups/`, `deploy/anvilonix-backups-argocd-override.json`, `deploy/incus-control-argocd-override.json`, `deploy/k8s/kustomization.yaml`). Nothing is pushed to GitLab.

Rollback: re-set the previous images from the table above (Control and Backups via their Argo overrides, Dashboard via `set image`). Nothing written by this feature is incompatible with older images: a renamed instance is just an instance with another name.

Smoke test: unauthenticated requests cannot tell old from new Control. The live (old) Control already answers this path with `401 {"error":"authentication required"}` because its login check runs before routing, so a bare 401 proves nothing. Use the file check instead:

```bash
kubectl -n incus-control exec deploy/incus-control -- ls /app/routes/instanceRename.js
kubectl -n incus-control exec deploy/incus-control -- grep -c renameInstance /app/lib/incusClient.js
```

Both must succeed on the new image (the old pod has neither). The authoritative check is verify step 32 below.

## 3. Verify (browser; use a disposable instance only)

Create `anvilonix-verify-rip` (a small container) and take one local backup of it through Protection. Then:

31. Protection → Recovery points for `anvilonix-verify-rip` shows **Restore in place…** beside Restore as new. With the instance **running**, the dialog says to stop it first and offers no action. Stop it.
32. **Restore in place…** now offers a name for the original (default `anvilonix-verify-rip-pre-restore-<date>`) and asks you to type the instance name. A wrong name is refused. Confirm: the Recent operations list shows `rename-instance` succeeded, the original appears under the new name (stopped), and the reviewed restore dialog opens with `anvilonix-verify-rip` prefilled.
33. Complete the restore. Expected: a new `anvilonix-verify-rip`, **stopped**, autostart off, a different UUID from the renamed original; the renamed original is untouched. Protection shows the recovery job.
34. Failure behavior: repeat 32 but cancel at the restore review. Expected: the original stays under its aside name and nothing else changes. Rename it back by the same flow in Control (or `incus rename`) and confirm both names behave.
35. Guard checks: restoring over an **existing** same-name instance without renaming first must be refused ("Destination instance already exists"); renaming to an existing name must be refused; try the restore from a **viewer** account (it must not even see the button).
36. Cleanup: delete both disposable instances with the existing Delete instance flow and remove the test backup, after checking exact-name prompts.

## 4. Not covered

Stopping the instance for you, automatic rollback, renaming from the instance details screen, restore of S3-archived backups on a cluster with several members (worth one extra manual run if you rely on it), destination credential management, Deploy/Backups account provisioning, and the SQLite store.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations, Control `operations.json` empty, no active restores, no safety lease, only the known stale `docker-host` run. Pushed with `ctr`; every blob verified in the registry.

- Control `restore-inplace-20261022-r1@sha256:3cf67df5434797e3b633fc16514b5c2f12969103c6a1d72471efe4b22490a563` (Argo override replaced): Synced/Healthy, 1/1 Running; `/app/routes/instanceRename.js` present and `renameInstance` in the client; public Control 200; live logs show normal traffic.
- Backups `restore-inplace-20261022-r1@sha256:a646634d292ee1cd1afb5d7ff4d1d46010b37a78ea992a68cf82af04b8ed065d` (Argo override replaced): Synced/Healthy; state intact (13 schedules, 103 runs, 2 targets); relaxed destination-name rule present.
- Dashboard `restore-inplace-20261022-r1@sha256:e9caff186a1721edd503d87209302c6113202782fb857465b1fb82f423093d5a` (`kubectl set image`): 1/1 Running; `/workspace/` and `/healthz` 200; the served `native-ui.js` contains the Restore in place dialog; the rename route returns 401 unauthenticated; `/data` still holds only the JSON files.
- Pins updated in `deploy/k8s/kustomization.yaml`, `deploy/anvilonix-backups-argocd-override.json` and `deploy/incus-control-argocd-override.json` (that file previously held an older Control digest; it now matches live). The same pins are in the working-tree `k8s/` files (uncommitted); `k8s/incus-control/deployment.yaml` pins a different, older image and was left as is. Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/control-app-before.json`, `/tmp/claude-1000/backups-app-before5.json`, `/tmp/claude-1000/dashboard-deploy-before5.json`.

Browser steps (passes 1–4 and 31–36 here) are still to do, signed in as you, on a disposable instance.
