# Phase 9 — Failure notifications

Anvilonix currently has no way to learn a scheduled backup failed short of
opening the UI and checking Recent Runs — true even for Docker sources when
incus-control is installed, since incus-control's own `backup-failed` alert
rule only ever covers Incus-type sources (it correlates by `apiUrl`+
`fingerprint` against incus-control's own server registry, which has no
concept of Docker hosts at all). This phase gives Anvilonix its own webhook
notification, independent of incus-control, so it works whether or not
that app is even installed.

Ports incus-control's proven `lib/alertWebhook.js` (generic/Slack/Discord
JSON formatting, plain Node `http`/`https`, no dependencies) rather than
redesigning it.

Same TDD conventions as every prior phase: failing test, verify it fails,
implement, verify it passes, full suite, `node --check`, commit, push, one
task at a time.

## Design decisions

- **Scheduled-run failures only, not manual "Back up now" failures** —
  matches incus-control's own `backup-failed` alert scope exactly (it also
  only ever watched scheduler-recorded runs). The rationale carries over
  unchanged: a manual click already shows its own error in the UI right in
  front of the person who triggered it; a notification exists for the case
  nobody's watching.
- **Best-effort, like every other cross-cutting side effect in this
  codebase** (remote copy, remote retention) — a broken/unreachable webhook
  must never fail the backup that already succeeded, or crash the scheduler
  tick for other due schedules.
- **Config lives in `backupStore.js`** as a new top-level `webhook` field,
  alongside the existing `schedules`/`runs`/`targets` — same shape and
  write-only secret pattern targets already use (`secretEnc`, encrypted
  under `ANVILONIX_SECRET`, never echoed back over the API).
- **`lib/backupScheduler.js` stays notification-agnostic.** It gets one new
  optional injected function, `notifyFailure({sourceId, instance, error})`,
  called best-effort right after `recordRun` on a failed tick — same
  dependency-injection shape `runBackup` already has, so the scheduler's own
  tests never need a real webhook or even know what "notify" means.

## Task 1: `lib/backupWebhook.js`

**Files:** Create `lib/backupWebhook.js`; Test: `test/backupWebhook.test.js`

- [ ] **Step 1: Write the failing test** — `formatWebhook(flavor, event)` for
`event = {status:'failed', sourceName, instance, error}`: generic JSON
shape, Slack `{text}`, Discord `{content}`. `postWebhook({url, flavor,
authHeader, authValue}, event)` POSTs it with an optional auth header,
resolves on any 2xx/3xx, rejects with `.expose:true` on a non-2xx status or
a request error, times out after 8s. Stub `http`/real local server for the
POST test (matches how the codebase already tests other real network code —
no live external target needed).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** — near-verbatim port of incus-control's
`lib/alertWebhook.js`, adapted to backup-run events instead of alert events.
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 2: Webhook config storage + routes

**Files:** Modify `lib/backupStore.js`; Create `routes/notifications.js`;
wire into `server.js`; Test: extend `test/backup-store.test.js` (or
wherever `backupStore` is tested), `test/routes-notifications.test.js`

- [ ] **Step 1: Write the failing tests.** `backupStore.getWebhookConfig()`/
`setWebhookConfig(patch)` round-trip, write-only (never returns the raw
secret). Routes: `GET /api/notification-config` (any authenticated role,
strips the secret — `{configured, url, flavor, authHeader}`), `PUT
/api/notification-config` (admin-gated, encrypts the secret under
`ANVILONIX_SECRET`, 501 if that's unset — same pattern source/target
registration already use), `POST /api/notification-config/test` (admin-
gated, sends a real test event through the configured webhook via an
injectable `postWebhook`).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 3: Wire into the scheduler

**Files:** Modify `lib/backupScheduler.js`, `server.js`; Test: extend
`test/backupScheduler.test.js`

- [ ] **Step 1: Write the failing test** — a failed due-schedule run calls
the injected `notifyFailure` with `{sourceId, instance, error}`; a
successful run never calls it; `notifyFailure` itself throwing/rejecting
never breaks the tick or blocks other due schedules from running
(best-effort, matches the design decision above).
- [ ] **Step 2: Run to verify it fails.**
- [ ] **Step 3: Implement** the scheduler-side call plus `server.js`'s
composition (resolve the failing source's name via `sourceStore.get()`,
decrypt the webhook secret, call `postWebhook`).
- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

## Task 4: UI — Notifications section

**Files:** Modify `public/index.html`, `public/app.js`; Test: extend
`test/public-app.test.js`

- [ ] **Step 1:** Add an admin-only `#notifications-section` (URL, flavor
select, auth header, auth token, Save, Send test, status message) — same
shape as incus-control's alert-config webhook fields.
- [ ] **Step 2:** Load/save/test wiring in `app.js`.
- [ ] **Step 3:** String-assertion test, run, commit.

## Task 5: Deploy + live verify

- [ ] Full suite green, build/push next `vN`, bump `k8s/anvilonix-backups/
deployment.yaml` (3 places), push, ArgoCD hard-refresh, poll for `1/1
Running`.
- [ ] Live check: stand up a small local HTTP listener (no external
infrastructure needed — this is self-contained, unlike the Docker/Incus
live checks), register it as the webhook URL through the real UI, and
either trigger the "Send test" button or a real scheduled-run failure to
confirm a real POST actually arrives with the right shape.
