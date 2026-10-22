# Reconciling interrupted operations — 2026-10-22

Dashboard still never replays work. An operation runs with the signed-in administrator's own Control session, held only in memory, so a restart cannot resume it and a separate worker would have no credential to act with. What changed: when an administrator next signs in, Dashboard checks the jobs a restart left as **needs-attention** against live state, using that administrator's session, and resolves the ones whose effect is now visible.

It runs once per session, in the background, read-only, for at most 25 jobs from the last seven days. For each it asks one question and only a **positive** answer changes anything:
- **rename instance:** the new name exists, the old one is gone, and the instance carries the reviewed UUID → succeeded.
- **delete instance:** the name is no longer listed → succeeded (and the deployment record is marked deleted, as the original run would have done).
- **stop / start:** the instance is Stopped / Running → succeeded. Restart is not checked (a final running state proves nothing about a restart).
- **create / grow storage pool, create managed bridge:** the pool exists, has the new size, or the bridge exists and reports Created → succeeded.
- **delete storage pool / network:** the resource no longer exists → succeeded.

A resolved job shows `Confirmed after restart: …. The original attempt was not replayed.` If the effect is **not seen**, the job stays needs-attention with a note such as "the instance still has its original name … may not have been applied; inspect the target before retrying": "not seen" can also mean Incus is still running the operation, so it is never turned into a failure. A check that errors, finds a replaced instance (different UUID), a connection whose endpoint or fingerprint changed, or a job with no recorded intent leaves the job untouched for the next sign-in.

To make this possible, jobs now record a small **intent** (names, the reviewed UUID, sizes); no credentials, cloud-init or specifications. Jobs created before this release have none and are not reconciled. Deployments, instance creation, snapshots, profile and resource edits, volume and backup work and restores are not checked (their effects are not reliably observable from Control); they stay needs-attention until you inspect them. Read-only roles never trigger it. It adds no process, no stored credential and no new data file; the records stay in `operations.json` (or the optional SQLite store).

What is deliberately not built: resuming or replaying jobs, a separate worker process, a service credential for Dashboard, and a shared database. See `docs/workspace-store.md` for the storage option. Code: `lib/reconcile.js`, `reconcile` in `lib/native.js`, the once-per-session trigger in `app.js`, `test/reconcile.test.js`. Deploying needs only the Dashboard image.
