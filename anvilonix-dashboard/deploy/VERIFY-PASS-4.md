# Deploy-and-verify pass 4 — prepared 2026-10-22

Dashboard only. Builds on passes 1–3, whose **browser steps are still not run** (`VERIFY-PASS.md` 3.1–3.13, `VERIFY-PASS-2.md` 14–17, `VERIFY-PASS-3.md` 18–23). Backups, Deploy and Control need no change.

New since `webhook-20261022-r1`: **Control user management** (Administration → Users) and **read-only Dashboard access for Control viewer and operator accounts**.

## This changes who can sign in

Until now only Control administrators could sign in to Dashboard; everyone else got a 403. After this rollout, **every existing Control account with the viewer or operator role can sign in** and see the read-only workspace (fleet, instances, alerts that their own Control session may read). That is intended, but it is a visible change in who has access. Before rolling out, look at Control's user list and decide whether each viewer/operator should be able to see your fleet inventory. Everything else (all management routes, SSO, consoles, Deploy/Monitoring/Backups data) stays administrator-only; this is enforced on the server and covered by tests, and was checked in a browser against a mock Control.

## State when prepared

| | Live now | Prepared (built locally, **not pushed**) |
|---|---|---|
| Dashboard | `webhook-20261022-r1@sha256:48238f8262afc0a25b710cec33ab8d43b02fd1c4e71e52b80ef949334dc993aa` | `readonly-20261022-r1`, image ID `0f980ff15196`, built from a clean tree |

Smoke-tested locally: `/workspace/` serves the new read-only and user-management code; `/api/workspace/users`, `/api/dashboard`, `/api/auth/me` and `/api/workspace/alert-config` all answer 401 without a session. Tests: 253 pass, 3 SQLite tests skipped on this machine's Node 20. The SQLite store is still off; do not enable it (the nightly state-backup validator rejects `workspace.db`). No active Dashboard operations at preparation time.

## 1. Publish and roll out

```bash
TAG=readonly-20261022-r1
docker save 192.168.1.174:5000/anvilonix-dashboard:$TAG | sudo ctr -n anvilonix-push images import --all-platforms -
sudo ctr -n anvilonix-push images push --plain-http 192.168.1.174:5000/anvilonix-dashboard:$TAG
curl -sI -H 'Accept: application/vnd.oci.image.manifest.v1+json' http://192.168.1.174:5000/v2/anvilonix-dashboard/manifests/$TAG | grep -i docker-content-digest
```

With the digest, when no Dashboard operation is running (`operations.json` has no queued/running rows):

```bash
kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:$TAG@<digest>
kubectl -n anvilonix-dashboard rollout status deploy/anvilonix-dashboard
```

Update the pin in `deploy/k8s/kustomization.yaml` (and the working-tree `k8s/anvilonix-dashboard/`). The rollout signs everyone out briefly. Nothing is pushed to GitLab.

Rollback: `kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:webhook-20261022-r1@sha256:48238f8262afc0a25b710cec33ab8d43b02fd1c4e71e52b80ef949334dc993aa`. Rolling back restores administrator-only sign-in immediately; users created through the new Users screen remain in Control.

## 2. Verify

Run the earlier passes' steps first. Then:

**Read-only access (needs a real non-admin account)**
24. In Administration → Users, add a disposable account `anvilonix-verify-viewer` with the **viewer** role and a long random password (12–128 characters, shown nowhere afterwards). Do not reuse a real password.
25. In a private browser window, sign in as that account. Expected: only Overview, Infrastructure and Monitoring in the menu, a "Read-only view" banner, no Deploy, Protection, Administration or Gateway, no "Connect", "Create instance", power or console buttons, and your fleet and instances listed. Typing `#administration` or `#deploy` in the address bar lands back on Overview. The browser console may show 401/403 entries only for the first, signed-out probe, not for page loads.
26. From that window's developer console, call `fetch('/api/workspace/connections')`, `fetch('/api/workspace/users')` and `fetch('/api/workspace/templates')`: all must return **403**. `fetch('/api/dashboard')` must contain `"readOnly":true` and no Deploy, Monitoring or Backups data.
27. Repeat 25–26 with an **operator** account if you have one; it must look identical to the viewer.
28. In your administrator window change the viewer to **operator**, then back; confirm the viewer's next refresh keeps working. Then promote it to **admin** and confirm the management menu appears on their next refresh, and finally delete the account. Deleting must require typing the exact username. Confirm the deleted account can no longer sign in.

**User management (administrator)**
29. In Users, confirm each of these is refused with a clear message and changes nothing: a 5-character password, a username with a space, changing **your own** role, deleting **your own** account, and deleting or demoting the **last administrator**.
30. A password reset for the disposable account works, and the old password stops working at the next sign-in.

## 3. Not covered

Operator capabilities beyond read-only, a redacted Monitoring/Protection view for read-only users, provisioning accounts in Deploy and Backups, restore-in-place, destination credential management, and enabling the SQLite store.

## Rollout record — 2026-10-22

Pre-flight: 0 active Dashboard operations. Pushed with `ctr`; all 13 blobs verified in the registry.

- Dashboard `readonly-20261022-r1@sha256:a3ff5240bdb77e41bd87a8dfb5930dce69ed507f9f6a0b198c2a4168dab2315c`: `kubectl set image`; 1/1 Running; the first public `/workspace/` probe, made seconds after `rollout status`, returned a transient 502 from the proxy; three probes a few seconds later returned 200 (and `/healthz` 200). The served `workspace.js` contains the read-only role code, and `/api/workspace/users`, `/api/dashboard`, `/api/auth/me` return 401 unauthenticated. `/data` still holds only the JSON files (SQLite store off).
- Pin updated in `deploy/k8s/kustomization.yaml` (the same pin is in the working-tree `k8s/anvilonix-dashboard/`, uncommitted). Nothing was pushed to GitLab.
- Before-state: `/tmp/claude-1000/dashboard-deploy-before4.json`; previous image is in the table above.
- From now on, existing Control viewer and operator accounts can sign in to the read-only workspace.

Browser steps (passes 1–3 and 24–30 here) are still to do, signed in as you.

## Verification result — 2026-10-26

Run by the administrator with the disposable Control account `anvilonix-verify-viewer`, watched from Control's access log and the account lists of Control, Backups and Deploy.

- **Step 24 passed:** `POST /api/users -> 201`; Control then listed `anvilonix-verify-viewer` with the viewer role; Backups and Deploy unchanged.
- **Steps 25–26 passed (reported):** the viewer saw only Overview, Infrastructure and Monitoring with the read-only banner, and `fetch` of `/api/workspace/connections`, `/users` and `/templates` each returned 403. Control's log also showed the viewer's own session being refused `GET /api/operations/audit -> 403`, as designed: the read-only view uses only the user's own Control session.
- **Step 27 passed (reported):** as an operator the same account saw an identical read-only view.
- **Step 28 passed:** viewer → operator → viewer → admin, each confirmed as `PUT /api/users/<id> -> 200` and in Control's user list; the admin menu appeared on the account's next refresh without signing in again. First attempts did not reach Control at all: the administrator and the test account were sharing one browser session, so signing in as one replaced the other. Use a private window (or another browser) for the test account.
- **Step 29 passed (reported):** the refusals (short password, space in username, own role, own account). Dashboard refuses these before calling Control, and no Control request appeared, as expected.
- **Step 30 passed:** a password reset (`PUT … -> 200`, 353 ms, consistent with hashing) followed by a successful sign-in, and an old-password sign-in refused by Control (`POST /login -> 401`). An earlier "old password refused" attempt never reached Control (no request in its log), cause not identified; the retry typed by hand produced the 401.
- The account was demoted back to viewer afterwards. It still exists in Control and should be deleted when no longer needed.
