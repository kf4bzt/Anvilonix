# Deploy-and-verify pass 9 — prepared 2026-10-22

Dashboard only. Adds **reconciliation of interrupted operations on the next administrator sign-in** (`docs/reconciliation.md`). Backups, Deploy and Control are untouched. The browser steps of earlier passes are largely still **not recorded as run**; this pass can be done in the same sitting.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `account-admin-20261022-r1@sha256:7c7f3c5025f922fe574070668ec9f917741b265528fed81e939df6e5cd1907e5` | `reconcile-20261022-r1`, image ID `cc6d7c140c5a` (clean tree) |

Smoke-tested locally: `/workspace/` serves, `/api/dashboard` answers 401 without a session, and the image loads `lib/reconcile.js` with its nine verifiers (rename and delete instance, stop, start, create/grow/delete pool, create bridge, delete network). Tests: 264 pass (3 SQLite tests skipped on Node 20), and the SQLite path passes on Node 22. Nothing about reconciliation has run against real interrupted jobs yet.

Live data at preparation: 146 operation records, 140 succeeded and **6 needs-attention**; none of the records has an `intent` (the field is new), so **those six will not be reconciled** and will stay needs-attention until you inspect them yourself. Only jobs submitted after this rollout get an intent. No active Dashboard operations.

## 1. Publish and roll out

```bash
TAG=reconcile-20261022-r1
docker save 192.168.1.174:5000/anvilonix-dashboard:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/anvilonix-dashboard:$TAG
curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/anvilonix-dashboard/manifests/$TAG | grep -i docker-content-digest
```

With the digest, when no Dashboard operation is running:

```bash
kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>
kubectl -n anvilonix-dashboard rollout status deploy/anvilonix-dashboard
```

Update the pin in `deploy/k8s/kustomization.yaml` (and the working-tree `k8s/anvilonix-dashboard/`). Nothing is pushed to GitLab. The rollout signs everyone out briefly.

Rollback: `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:account-admin-20261022-r1@sha256:7c7f3c5025f922fe574070668ec9f917741b265528fed81e939df6e5cd1907e5`. Older images ignore the extra `intent` field on records.

## 2. Verify

**Records now carry an intent (no secrets)**

59. Do one harmless disposable action through Dashboard (for example stop and start a disposable container, or rename a disposable instance). Then:

```bash
kubectl -n anvilonix-dashboard exec deploy/anvilonix-dashboard -- node -e "const r=JSON.parse(require('fs').readFileSync('/data/operations.json','utf8'));console.log(JSON.stringify(r.slice(0,2).map(j=>({kind:j.kind,status:j.status,intent:j.intent})),null,1))"
```

The newest records must show an `intent` containing only names, a UUID or a size (for example `{"action":"stop"}` or `{"newName":"…","expectedUuid":"…"}`), and nothing resembling a password, key or cloud-init text.

**Reconciliation, using an interrupted job (timing-dependent; disposable instance only)**

60. Submit a graceful **Stop** on a disposable VM or container that takes a few seconds to stop, and within about two seconds run `kubectl -n anvilonix-dashboard delete pod -l app=anvilonix-dashboard`. The pod restarts; the Stop usually still completes at Incus. Sign in again. Within a few seconds Recent operations should show that job as **succeeded** with the message "Confirmed after restart: the instance is Stopped. The original attempt was not replayed." If the stop had not completed, the job stays needs-attention with a note ("the instance is Running … may not have been applied") instead. Either outcome is correct; a wrong outcome would be a job marked succeeded while the instance is still running, or Dashboard issuing a second Stop (check `kubectl logs` and the instance's own operation list in Incus).
61. The same session: refreshing the page repeatedly must not re-check the job (reconciliation runs once per session; sign out and in to run it again).
62. The six pre-existing needs-attention records are unchanged (no `reconciled`, no `observation` fields). They have no intent, so this is expected:

```bash
kubectl -n anvilonix-dashboard exec deploy/anvilonix-dashboard -- node -e "const r=JSON.parse(require('fs').readFileSync('/data/operations.json','utf8'));console.log(JSON.stringify(r.filter(j=>j.status==='needs-attention').map(j=>[j.kind,!!j.intent,j.reconciled||null,j.observation||null])))"
```

63. From a non-administrator session (pass 4), sign in and confirm nothing in Recent operations changes and the Dashboard log shows no extra requests to Control for instance details.

## 3. Not covered

Reconciliation of deployments, instance creation, snapshots, profile and resource edits, volume and backup work, and restores (not checkable from Control); resuming or replaying jobs; a separate worker process; and enabling the SQLite store.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations. Pushed with `ctr`; all 13 blobs verified in the registry.

- Dashboard `reconcile-20261022-r1@sha256:194fab48974c2cb8abc25408053e3b440171d70524f39414bc9ed231282a1741` (`kubectl set image`): 1/1 Running; three public probes of `/workspace/` and `/healthz` all 200; `/api/dashboard` 401 unauthenticated; the image loads all nine reconciliation verifiers; `/data` still holds only the JSON files; the 146 operation records (140 succeeded, 6 needs-attention) are unchanged.
- Pin updated in `deploy/k8s/kustomization.yaml`; the same pin is in the working-tree `k8s/anvilonix-dashboard/` (uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/dashboard-deploy-before9.json`; previous image is in the table above.

Browser steps (59–63 here, plus any earlier ones still open) are to do, signed in as you, on a disposable instance.

## Verification result — Block F, 2026-10-23 (recorded 2026-10-26)

- **Step 59 passed.** Eight power actions submitted through Dashboard after the rollout (starts and stops on `anvilonix-application-check-20261020` and `anvilonix-boot-check-20261020`) each recorded an intent containing only the action (`{"action":"start"}` or `{"action":"stop"}`): no names beyond the job's own fields, no credentials, no cloud-init.
- **Step 60 accepted on automated-test coverage (administrator's decision).** Three live attempts did not produce an interrupted job. Two manual pod deletions landed after the Stop had finished. The third used a one-shot trigger (approved by the administrator) that deleted the Dashboard pod about a second after a Stop on `anvilonix-application-check-20261020` entered `running`; the Stop still completed and recorded `succeeded`, because a graceful `kubectl delete pod` sends SIGTERM, `server.js` has no signal handler, Node as the container's first process ignores SIGTERM without one, and Kubernetes only kills it after the 30-second grace period, so any job shorter than that finishes. What the live run did confirm: the restart created no needs-attention record and **nothing was replayed** (record count unchanged, no duplicate Stop). The reconciliation path itself (a job left needs-attention, then resolved or noted on the next sign-in) is covered by `test/reconcile.test.js` on Node 20 and 22, not observed live. A live check would need an immediate kill (`--grace-period=0 --force`, with a backup of `operations.json` first) or an operation longer than 30 seconds.
- **Step 61:** not applicable without an interrupted job.
- **Step 62 passed.** The six pre-existing needs-attention records are unchanged: none has an intent, a `reconciled` flag or an `observation`.
- **Step 63:** not run (needs a non-administrator session).
- State at recording: 154 records (148 succeeded, 6 needs-attention), 8 with an intent, 0 reconciled. The Dashboard pod had been recreated again at 2026-10-26 09:20:57 UTC, not by this session; its records were intact.
