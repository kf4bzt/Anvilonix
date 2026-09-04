# Phase 10 — Manual-backup retention + fix `bin/init.js`

Two independent fixes from the "what else can we do to make it better" list,
bundled under one phase since both are small, surgical bug fixes rather than
new features. Same TDD conventions as every prior phase.

## Part A — Manual "Back up now" backups never get pruned

**The gap:** `toPrune()`-based retention only ever runs from
`server.js`'s `runScheduledBackup`. A manual click bypasses it entirely, so
if an instance has a schedule with retention configured, a manual backup
still accumulates forever alongside the scheduled ones — the exact
capability the retention setting is supposed to guarantee. Confirmed by
reading `routes/backups.js`'s POST handler: it calls `performBackup`/
`dockerBackup` and optionally `copyToRemote`, with no pruning step at all.

**Design decision:** retention is a property of "the instance," not of
"how this particular run was triggered." After *any* successful backup
(manual or scheduled), if a schedule with retention exists for that
source/instance, apply the same pruning rule — local and, when a remote
target was actually involved, remote too. No new config surface: this
reuses the schedule's own `retention` settings exactly as scheduled runs
already do.

### Task 1: Factor local/remote pruning out of `server.js`

**Files:** Modify `lib/performBackup.js`; Test: extend
`test/performBackup.test.js`

- [ ] **Step 1: Write the failing test** for two new exports:
`pruneLocalRetention({sourceId, instance, storageTarget, retention})` (no-op
returning `[]` when retention is unset/both zero; otherwise lists, prunes,
returns the pruned names — same behavior `runScheduledBackup`'s inline block
has today) and `pruneRemoteRetention({sourceId, instance, remoteUploader,
retention})` (same shape, against a remote uploader).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** — lift the two inline blocks out of `server.js`
verbatim, parameterized.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

### Task 2: Use the shared helpers from both callers

**Files:** Modify `server.js`, `routes/backups.js`; Test: extend
`test/routes-backups.test.js`

- [ ] **Step 1: Write the failing test** — a source/instance with a
schedule (`retention: {keepLast: 1}`) that already has one backup: a manual
`POST .../backups` creates a second backup and the first one is gone
afterward. A source/instance with **no** schedule: manual backups
accumulate exactly as before (no regression — this must not require a
schedule to exist just to create backups).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** — `server.js`'s `runScheduledBackup` calls the
Task 1 helpers instead of its inline blocks (pure refactor, behavior
unchanged, existing scheduler tests must still pass unmodified). The manual
POST route looks up `getBackupStore().getSchedule(sourceId, instance)`
after creating the backup (and after any ad-hoc remote copy) and, if one
exists, calls the same helpers.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Part B — `bin/init.js` hangs on Node 26 when stdin isn't a real TTY

**Root cause, confirmed by reproducing it directly:** two sequential
`readline/promises` `rl.question()` calls against a *piped* (non-TTY) stdin
— the second call never resolves on Node 26.8.1, surfacing only as an
"unsettled top-level await" warning and an indefinite hang. `for await (const
line of rl)` (async-iterating the same interface instead of calling
`question()` twice) reproduces the identical two-prompt UX but does not
hang — verified directly against both piped input and immediate EOF before
touching the real file.

### Task 3: Fix the prompt loop

**Files:** Modify `bin/init.js`; Test: `test/bin-init.test.js` (spawns the
real script as a child process — this is an I/O/process-behavior bug, so
only a real spawn with piped stdin actually exercises it; extracting the
logic into a unit-testable pure function would test around the bug, not the
bug itself)

- [ ] **Step 1: Write the failing test.** Spawn `node bin/init.js` with
`CONFIG_PATH`/`USERS_PATH` pointed at a temp dir and piped stdin
(`"testadmin\ntestpw123\n"`); assert it exits `0` **within a bounded
timeout** (the whole point — the current code hangs past any reasonable
timeout) and the resulting `users.json` contains the created admin. A
second case: empty/EOF stdin exits `1` with the existing "required" error,
promptly, not hung.
- [ ] **Step 2: Run to verify it fails** (times out / hangs on current
`main`).
- [ ] **Step 3: Implement** — replace the two `rl.question()` calls with a
`for await` loop over the same `rl` interface, collecting exactly two
answers (prompting for the second between them), preserving the exact
existing prompt text, trimming, and validation behavior.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Deploy + verify

- [ ] Full suite green, build/push next `vN`, bump `k8s/anvilonix-backups/
deployment.yaml` (3 places), push, ArgoCD hard-refresh, poll for `1/1
Running`.
- [ ] Live check: a real manual "Back up now" against a source/instance
with `keepLast:1` configured actually prunes the prior backup (reuse a
disposable source the same way prior live checks have). `bin/init.js`'s fix
is inherently already live-verified by Task 3's own spawn-based test — no
separate live check needed for that half.
