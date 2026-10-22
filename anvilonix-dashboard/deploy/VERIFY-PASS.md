# Deploy-and-verify pass — prepared 2026-10-22

Covers everything committed after the live `database-discovery-20261022-r1` images: SPICE tests un-skipped, storage pool create/grow/delete, managed bridge edit/delete, profile device/config editing, alert rule editing (plus the alert viewer fix), custom templates, and source-wide backup policy.

## State when prepared

| | Live now | Prepared |
|---|---|---|
| Dashboard | `anvilonix-dashboard:database-discovery-20261022-r1@sha256:2fdad7dcdcc33cbca6191b2d99f2540a6a847d99334aea8550d719684806c939` | `anvilonix-dashboard:native-ops-20261022-r1`, built locally from clean HEAD (image ID `46b612bf3367`), **not pushed** |
| Backups | `anvilonix-backups:database-discovery-20261022-r1@sha256:4ca9f65e16c1fe941990cbf7d8e2eaf0309ce99e65e8681330caa54997793916` | `anvilonix-backups:native-ops-20261022-r1`, built from the working tree (image ID `3a149f137e1e`), **not pushed** |

Both images build, boot, and serve the new files; Backups imports `workspacePolicies.js`. Control needs no change: every new Dashboard feature calls Control routes that already exist. Dashboard 235 and Backups 437 tests pass.

Caveats before you start:
- The Backups image contains the **uncommitted** Backups working tree (the new `workspacePolicies.js` plus your other pending changes). Commit it first if you want the deployed image reproducible from Git.
- Dashboard runs as a plain Deployment (`kubectl -n anvilonix-dashboard`), not an Argo Application. Backups is Argo-managed, and its live Application carries a Kustomize image override (saved in `deploy/anvilonix-backups-argocd-override.json`) that wins over `k8s/anvilonix-backups/deployment.yaml`.
- Both services use one replica with Recreate and in-memory sessions: each rollout signs everyone out and briefly interrupts the service. Do it when no backup, recovery or deployment job is running (check Recent operations and `kubectl -n anvilonix-backups logs`).

## 1. Publish images (outward-facing: needs your go-ahead)

```bash
docker push 192.168.1.174:5000/anvilonix-backups:native-ops-20261022-r1
docker push 192.168.1.174:5000/anvilonix-dashboard:native-ops-20261022-r1
docker inspect --format '{{index .RepoDigests 0}}' 192.168.1.174:5000/anvilonix-backups:native-ops-20261022-r1
docker inspect --format '{{index .RepoDigests 0}}' 192.168.1.174:5000/anvilonix-dashboard:native-ops-20261022-r1
```

Pin by digest, as every previous release did. Use the digests printed above wherever `<DIGEST>` appears below.

## 2. Roll out, Backups first

Backups first, because the Dashboard's policy feature calls a Backups route that does not exist in the old image (everything else degrades gracefully).

Backups: set the Application's image override to the new tag and digest, keeping the existing patches (`kubectl -n argocd edit application anvilonix-backups`, change only the `images` entry), then wait for Synced/Healthy:

```bash
kubectl -n argocd get application anvilonix-backups
kubectl -n anvilonix-backups rollout status deploy/anvilonix-backups
```

Also update the image reference in `k8s/anvilonix-backups/deployment.yaml` (two places) and `deploy/anvilonix-backups-argocd-override.json` so a future Application recreation does not roll back.

Dashboard: update `newTag` and `digest` in both `k8s/anvilonix-dashboard/kustomization.yaml` and `deploy/k8s/kustomization.yaml`, then:

```bash
kubectl apply -k k8s/anvilonix-dashboard
kubectl -n anvilonix-dashboard rollout status deploy/anvilonix-dashboard
kubectl -n anvilonix-dashboard logs deploy/anvilonix-dashboard --tail=20
```

Committing and pushing these pins to GitLab is your decision; nothing here pushes.

## 3. Verify

Order matters: read-only checks first, then writes on disposable resources only. Name every disposable object `anvilonix-verify-*`, note it as you go, and remove only what you created. Sign in yourself (Dashboard never asks me for credentials).

**Smoke (read-only)**
1. `https://dashboard.timsseclab.com/workspace/` loads and signs in; all six modules open; no console errors.
2. Monitoring → Alert rules shows the eleven rules and the webhook **host** only (this viewer was broken before). Expected: no "Configuration unavailable".
3. Deploy → Service library shows the built-in cards with an Export button and an Import template button.
4. Infrastructure → Resources → a pool, a bridge and a profile each show their new buttons (Grow/Delete pool, Edit/Delete bridge, Edit devices and config).
5. Protection shows a **Backup policy** button per matched source.

**Safe writes (reversible)**
6. Alert rules: change one threshold, save, refresh, confirm it stuck, set it back.
7. Templates: export a built-in, change its `id` to `anvilonix-verify-web`, import it (read the cloud-init review, type the id), confirm it appears as Custom, remove it.
8. Profile settings: create a throwaway profile first (existing Resources flow), add a `user.verify` config key and a proxy device, review, apply, re-open and confirm values and untouched keys, then remove them. Do **not** try this first on `default`.
9. Bridge: create `verifybr0` with the existing managed bridge flow (IPv4 none), edit its description and MTU, then delete it. Confirm deletion is refused while a test NIC references it, if you want to see that guard.
10. Storage pool: create `verify-pool` (dir, then optionally btrfs loop 1GiB on a standalone server), grow the loop pool, then delete it. Clustered servers are intentionally refused for pool and bridge changes.
11. Backup policy: on a source, **Review** a policy and read the impact lists, then cancel. Applying creates schedules for every instance that lacks one, so apply only if you want that; afterward confirm the existing instance-level schedules are listed as kept and unchanged. Disabling the policy pauses only the schedules it created.

**Failure behavior to spot-check**
12. Re-using a review after another change, or after five minutes, is rejected with a clear "review again" message.
13. A VM graphical console opens for a running disposable VM, and closes on dialog close (SPICE was already deployed; this only confirms no regression).

## 4. Rollback

```bash
# Dashboard
kubectl -n anvilonix-dashboard set image deploy/anvilonix-dashboard app=192.168.1.174:5000/anvilonix-dashboard:database-discovery-20261022-r1@sha256:2fdad7dcdcc33cbca6191b2d99f2540a6a847d99334aea8550d719684806c939
```

For Backups, restore the previous `images` entry on the Application (the previous digest is in the table above). Data written by the new features is left in place and is ignored by the old images: `custom-templates.json` in the Dashboard data volume, and backup policies and the schedules they created in the Backups state. Apply a policy only after you are comfortable keeping those schedules; disabling the policy pauses them but does not delete them.

## 5. Not covered

Live restore, destination credential management, alert webhook editing, and the identity/credential/database migration items are not built. Nothing in this pass exercises restore of real data. Large VM backups remain out of scope for verification, per the earlier backup validation notes.
