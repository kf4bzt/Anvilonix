# One-sitting verification plan — 2026-10-22

Everything is **already deployed**; nothing in this document rolls anything out. Passes 1–9 left browser checks that were never run, and they are scattered across nine files. This puts them in one safe order. Step numbers match the pass files (`VERIFY-PASS.md` … `VERIFY-PASS-9.md`), which keep the details, exact commands and expected results.

## What is live now

| Service | Image tag |
|---|---|
| Dashboard | `reconcile-20261022-r1` |
| Backups | `account-admin-20261022-r1` |
| Deploy | `account-admin-20261022-r1` |
| Control | `restore-inplace-20261022-r1` |

Nothing below needs a new image unless a check fails and you want it fixed.

## Do not touch (real or service data)

- Deploy's local account **`admin`**: Dashboard logs in to Deploy as it. Resetting or deleting it breaks Dashboard's Deploy data.
- Your administrator `kf4bzt` and the real account `jason`, in Control, Deploy and Backups.
- Production backups, production instances, the `default` profile, real S3 destinations, and the live alert webhook's real credentials (steps that touch it say how to recover).
- Anything you did not create for this sitting. Prefix every disposable object `anvilonix-verify-` and remove only those.

## Preparation (ten minutes)

1. A private/incognito browser window for the non-admin steps.
2. A **disposable** small container `anvilonix-verify-rip` (also used for backups, restores and stops) and optionally a small disposable VM for the console and slow-stop checks.
3. A disposable S3 bucket with a **throwaway** key pair (destinations), or skip block D.
4. A disposable webhook receiver (a request-bin or `nc -l`) if you want to test destination changes, or skip those steps.
5. Two spare long random passwords (12+ characters) for disposable accounts.
6. Terminal open with `kubectl` for the log and data checks.

## Block A: read-only smoke (15 minutes, safe)

Steps **1, 2, 3, 4, 5** (`VERIFY-PASS.md`), **14, 15** (`-2`), **18** (`-3`), **37** (`-6`), **46, 53** (`-7`/`-8`: buttons only, click nothing yet).
Expect: all pages load, no console errors, no secrets anywhere in responses (look at the network tab for steps 2, 18, 37).

## Block B: reversible changes to Dashboard's own settings

Steps **6** (alert threshold), **12** (a review expires), **20, 22** (webhook format-only edit, refusals; skip 19, 21, 23 unless you accept a real test message and the secret-drop risk).

## Block C: infrastructure changes on disposable resources

Steps **7** (template import/export), **8** (profile), **9** (bridge), **10** (pool), **13** (console). One disposable object each; delete them afterwards.

## Block D: backups, restores and destinations (disposable data only)

Steps **16, 17** (backup deletion), **11** (policy: review and cancel), then **31–36** (restore in place), then, only with the throwaway bucket, **38–45** (destinations).

## Block E: accounts, roles and sessions

Steps **24–30** (non-admin and user management), **47–52** (provisioning), **54–58** (password reset and deletion: use `anvilonix-verify-acct`, never the do-not-touch accounts).

## Block F: interrupted-operation reconciliation (last, it restarts Dashboard)

Steps **59–63**: record the intent, then the timing-dependent kill during a slow Stop on a disposable instance. Do this **last**, because the pod restart signs you out and ends any open review.

## If something fails

- Note the step number, the exact message, and the time. Do not retry destructive steps.
- Dashboard: `kubectl -n anvilonix-dashboard logs deploy/anvilonix-dashboard --tail=100`. Backups, Deploy and Control the same way in their namespaces.
- Each pass file has its rollback command and a saved before-state in `/tmp/claude-1000/`.
- Report back the step numbers and I can fix, rebuild and re-roll just what is needed.

## Cleanup checklist

Disposable instances, profile, bridge, pool, custom template, test backup, test S3 destination, test accounts in Control, Deploy and Backups (Deploy's can only be removed with the new **Delete account** flow, step 56), the disposable webhook receiver, and the throwaway S3 key at the object store.

## Known leftovers to decide on, not part of verification

- The six old needs-attention operation records have no intent and will stay as they are.
- Repo pins under `k8s/` and the Backups, Deploy and Control source changes are uncommitted in your working tree by design (those trees hold other work); the matching deployed images contain exactly those changes and nothing else, as the per-pass diff checks recorded.
- Nothing was pushed to GitLab. Argo's Git `main` still points at older image pins for Backups and Control, so recreating those Applications from Git would roll them back until the pins are pushed.
