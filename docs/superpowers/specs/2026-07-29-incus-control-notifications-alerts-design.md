# Incus Control — Notifications & Alerts (Milestone 4, sub-project 2)

**Date:** 2026-07-29
**Status:** Approved (design)
**App:** `incus-control/`
**Roadmap:** Milestone 4 — Operations (v0.5), second sub-project.

## Summary

Turn the panel from something you watch into something that tells you when
something is wrong. A single in-pod evaluator polls each registered server's
signals, raises and auto-resolves **alerts** for four conditions, surfaces them
in an **in-app feed**, and optionally POSTs them to a generic **webhook**
(Discord / Slack / ntfy / Gotify / Home Assistant / custom).

## Architecture

- A single **in-pod evaluator tick** (same pattern and safety as the backup
  scheduler — `replicas: 1` + `Recreate`, no leader election) runs every ~60s.
- Each tick gathers signals per server, computes the set of **currently-firing**
  conditions, diffs against the persisted active alerts to **fire** new ones and
  **auto-resolve** cleared ones, delivers changes, and saves state.
- State lives in a new `alertStore` (atomic JSON on the data PVC, same discipline
  as `backupStore`/`operationalStore`).
- Webhook auth is **encrypted at rest** via the existing `secretBox`
  (`BACKUP_SECRET`); when that secret is unset the webhook is simply unavailable
  (config route returns 501), and in-app alerts still work.

## The rules

Evaluated each tick from these signals:

- **server-unreachable** — per-server reachability (as `overview.summarizeServer`
  determines it; a throwing client = unreachable). Stateless predicate: fires
  while unreachable, clears when it responds.
- **storage-pressure** — a pool's `used/total` ≥ threshold (default **85%**,
  configurable). Fires per pool over threshold, clears when it drops back.
- **member-down** — a cluster member with status `Evacuated` or `Offline`
  (only when the server is clustered). Clears on recovery.
- **instance-down** — an instance the evaluator has **observed `Running`** at
  least once is now `Stopped`. A persisted "seen-running" marker prevents
  alerting on instances you deliberately keep stopped. Clears when `Running`
  again.
- **backup-failed** — event-based: new `backupStore` runs with `status=failed`
  since the last-seen run cursor. One alert per failed run (auto-resolved
  immediately — it is a point-in-time event, kept in history).

**State ownership:** unreachable / storage / member are stateless predicates.
`instance-down` needs a persisted seen-running set. `backup-failed` needs a
last-seen run id cursor. All of this lives in `alertStore.evaluatorState`.

## Alert lifecycle

- Key: `serverId:rule:subject` (subject = pool name / instance name / member
  name / run id; empty for server-level). Stable so re-evaluation dedups.
- Fields: `key, rule, serverId, subject, severity, title, message, firstSeen,
  lastSeen, state` (`active` | `resolved`).
- Firing delivers once; while active, re-evaluation only updates `lastSeen` (no
  re-delivery). Clearing sets `resolved` + delivers a resolve. History is capped
  (e.g. 500).
- Severity: unreachable/backup-failed = `critical`; member-down/instance-down =
  `warning`; storage-pressure = `warning` (→ `critical` at ≥95%).

## Delivery

- **In-app feed** — a topbar **bell** with an unread-count badge and a panel
  listing active alerts then recent resolved, severity-colored. Any authenticated
  user can view. Ack (operator) dismisses an active alert from the feed.
- **Webhook (optional, admin)** — one channel:
  `{ url, flavor, authHeader?, secretEnc }`. `flavor` shapes the POST body:
  - `generic` → `{ event, severity, title, message, serverId, ts }`
  - `slack` → `{ text }`
  - `discord` → `{ content }`
  Optional `authHeader` name + secret value (encrypted). Best-effort POST with a
  short timeout; the outcome is recorded, not retried. A **"Send test"** action
  posts a sample payload.

## Data model — `lib/alertStore.js` (atomic JSON)

- `config`: `{ rules: { serverUnreachable:{enabled}, storagePressure:{enabled, thresholdPct}, memberDown:{enabled}, instanceDown:{enabled}, backupFailed:{enabled} }, webhook: { url, flavor, authHeader, secretEnc } | null }`
- `active`: map of `key → alert`
- `history`: capped array of resolved/fired alerts
- `evaluatorState`: `{ seenRunning: string[], lastRunCursor: string|null }`

## Routes

- `GET /api/alerts` (any authed) — `{ active, history }`.
- `POST /api/alerts/:key/ack` (operator) — resolve/dismiss an active alert.
- `GET /api/alert-config` (admin) — rules + webhook (secret omitted; shows
  `webhookConfigured`).
- `PUT /api/alert-config` (admin) — update rules + webhook; secret write-only;
  501 if setting a webhook secret while `BACKUP_SECRET` is unset.
- `POST /api/alert-config/test` (admin) — send a test webhook (uses the injected
  poster).

## Pure, testable pieces

- `evaluateRules(signals, config, evaluatorState)` → `{ firing: alert[], nextState }`
  — deterministic, no I/O. `signals` is a normalized per-server bundle
  (`{ serverId, reachable, pools, instances, members }`) plus the new failed runs.
- `diffAlerts(activeMap, firing)` → `{ toFire, toResolve, nextActive }`.
- `formatWebhook(flavor, event)` → the POST body object.
- The evaluator tick (gather → evaluate → diff → deliver → persist) and the
  webhook `post()` are **injected** so tests use fakes — no real network, no
  timers in assertions (tick called directly with an injected clock).

## Gating

Admin: alert config + webhook. Operator: ack. Any authed: view feed.

## Testing

- Pure logic unit-tested: `evaluateRules` (each rule fires/clears; seen-running
  marker; backup cursor advance), `diffAlerts` (fire/resolve/dedup),
  `formatWebhook` (each flavor).
- `alertStore` round-trip (config/active/history/state) on a temp file.
- Routes via `supertest` with a fake signal-gatherer + fake webhook poster
  (gating, secret write-only, 501 without `BACKUP_SECRET`, ack).
- Evaluator tick tested with injected clock + fake gatherer + fake poster.
- Front-end via string-assertion (bell/badge, feed panel, config UI).

## Deployment

Standard GitOps: build/push `192.168.1.156:5000/incus-control:v46`, bump
`k8s/incus-control/deployment.yaml`, push main. No new K8s wiring — reuses the
already-added optional `BACKUP_SECRET`.

## Non-goals (YAGNI)

- No email/SMTP (webhook covers Discord/Slack/ntfy/Gotify/HA/custom).
- No per-rule custom scripting or user-defined expressions.
- No multi-channel fan-out (one webhook).
- No flapping-suppression windows beyond active-alert dedup.
- No multi-replica / distributed evaluator.
