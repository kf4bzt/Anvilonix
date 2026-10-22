# Deploy-and-verify pass 6 — prepared 2026-10-22

Adds **S3 backup destination management** (Backups + Dashboard; Control and Deploy untouched). The browser steps of passes 1–5 are **still not run** (`VERIFY-PASS.md` 3.1–3.13, `-2` 14–17, `-3` 18–23, `-4` 24–30, `-5` 31–36).

This is the only Dashboard feature that handles storage credentials. Read `docs/backup-destinations.md` first.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Backups | `restore-inplace-20261022-r1@sha256:a646634d292ee1cd1afb5d7ff4d1d46010b37a78ea992a68cf82af04b8ed065d` | `destinations-20261022-r1`, image ID `1069e8821208` |
| Dashboard | `restore-inplace-20261022-r1@sha256:e9caff186a1721edd503d87209302c6113202782fb857465b1fb82f423093d5a` | `destinations-20261022-r1`, image ID `61f42345afc5` (clean tree) |

Checked: hashing every code file in the live Backups pod against the local tree shows exactly one difference, `server.js`, plus the new `routes/workspaceTargets.js`. So the Backups image ships only this feature. Smoke-tested locally: Backups imports the new route and `server.js`; Dashboard serves the Backup destinations button and dialog and answers 401 on the new `destinations` route. Tests: Backups 448, Dashboard 257 (3 SQLite tests skipped on Node 20). The dialog has not been exercised in a browser or against a real bucket.

Live prerequisites checked read-only: Backups has `ANVILONIX_SECRET` set (without it saving fails with 501 and stores nothing), and a local Backups account `kf4bzt` with the **admin** role exists. Destination management requires that local administrator account, not just a Dashboard session. No active Dashboard operations at preparation time.

## 1. Publish and roll out

```bash
TAG=destinations-20261022-r1
for a in anvilonix-backups anvilonix-dashboard; do
  docker save 192.168.1.174:5000/$a:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
  sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/$a:$TAG
  curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/$a/manifests/$TAG | grep -i docker-content-digest
done
```

Pre-flight (nothing running): Dashboard `operations.json` has no queued/running rows; Backups has no running export or restore and no safety lease (only the known stale `docker-host` record). Then, Backups first:

1. **Backups (Argo):** save `kubectl -n argocd get application anvilonix-backups -o json > before.json`, replace `spec.source.kustomize.images[0]` with `192.168.1.174:5000/anvilonix-backups=192.168.1.174:5000/anvilonix-backups:destinations-20261022-r1@<digest>` (keep the patches), wait for Synced/Healthy, and confirm the state counts are unchanged (13 schedules, 103 runs, 2 targets).
2. **Dashboard:** `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>` and `rollout status`.

Update the repo pins (`deploy/k8s/kustomization.yaml`, `deploy/anvilonix-backups-argocd-override.json`, and the working-tree `k8s/` copies). Nothing is pushed to GitLab. Each rollout signs users out and briefly interrupts that service.

File check that distinguishes old from new Backups (an unauthenticated request cannot; the old image also answers 401 for unknown paths):

```bash
kubectl -n anvilonix-backups exec deploy/anvilonix-backups -c app -- ls /app/routes/workspaceTargets.js
```

Rollback: re-set the previous images from the table (Backups via its Argo override, Dashboard via `set image`). Destinations you saved remain in Backups and keep working; the older images simply do not show the dialog.

## 2. Verify

Run the earlier passes' steps first. Then, **first read-only**:

37. Protection → Protection schedules shows **Backup destinations**. Open it: your existing destinations are listed with type, bucket, endpoint host and "N schedule(s), M archive(s)". S3 ones have Test, Edit and Delete; SFTP ones say "Managed in Backups". Inspect the network response: it must contain no access key, secret key or encrypted blob.
38. **Test** on an existing S3 destination reports reachable. (This makes one real request to the bucket.)
39. Edit a destination: change nothing and save with both credential fields blank. It must save, re-check the bucket only if settings changed, and keep working (run Test again).

**Then writes, using a disposable bucket and a throwaway key pair, never production keys:**

40. **Add S3 destination** with wrong credentials: refused with the S3 error code and nothing saved (the list is unchanged). With correct ones: saved, appears in the list, Test succeeds. Look at the Backups log line: `kubectl -n anvilonix-backups logs deploy/anvilonix-backups -c app | grep destination-` must show `destination-created` with your username, the id and name, and **no key material**.
41. Duplicates: adding the same endpoint and bucket again, or the same name in another case, is refused.
42. Edit the new destination and change only the **endpoint** with the credentials blank: refused ("needs new credentials"). Change the endpoint with new credentials: accepted.
43. Attach the new destination to one disposable instance's schedule (existing schedule dialog), then try **Delete**: refused while the schedule uses it. Detach it, delete with the wrong name (refused) and the right name (removed). The bucket contents are untouched.
44. Revoke the throwaway key on the object store and press **Test**: it reports a failure rather than success.
45. From a **non-administrator** Dashboard session (see pass 4), `fetch('/api/workspace/protection/destinations/list',{method:'POST'})` must return 403.

## 3. Not covered

SFTP destinations (listed only), S3 session tokens and path prefixes in the form, Deploy/Backups account provisioning, unified credentials beyond the read-only check, the SQLite store, and a real restore from a destination you add here.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations, no active restores, no safety lease, only the known stale `docker-host` run. Pushed with `ctr`; every blob verified in the registry.

- Backups `destinations-20261022-r1@sha256:286effdc6740b1b0f4a8698569b18ae70fc0e7ea7a8f5dc494b0c9a408876eff` (Argo override replaced): Synced/Healthy, 1/1 Running; `/app/routes/workspaceTargets.js` present; state intact (13 schedules, 103 runs, 2 targets); the new route answers 401 `Workspace authorization required`.
- Dashboard `destinations-20261022-r1@sha256:19e4dbd4ab130851d7411b182a7d6053da63d70749613181117e38d7752959ac` (`kubectl set image`): 1/1 Running; three public probes of `/workspace/` and `/healthz` all 200; the served `native-ui.js` contains the destinations dialog; the destinations route returns 401 unauthenticated; `/data` still holds only the JSON files.
- Pins updated in `deploy/k8s/kustomization.yaml` and `deploy/anvilonix-backups-argocd-override.json`; the same pins are in the working-tree `k8s/` files (uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/backups-app-before6.json`, `/tmp/claude-1000/dashboard-deploy-before6.json`.

Browser steps (passes 1–5 and 37–45 here) are still to do, signed in as you. Use a disposable bucket and throwaway keys for the write steps.
