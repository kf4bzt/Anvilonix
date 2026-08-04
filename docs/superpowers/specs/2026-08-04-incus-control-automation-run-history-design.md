# Incus Control — Automation Run History — Design

## Context

The last remaining Milestone 4 sub-project. Per earlier project notes, this item "absorbs the deferred fleet-wide backup-runs UI" — a gap noted during the Backups & Retention epic: `GET /api/backup-runs` already exists and already supports fleet-wide, unfiltered queries (`serverId`/`instance` are optional params), but the only UI that ever calls it is the per-instance Backups dialog, which always passes a specific `serverId`+`instance`. There has never been a view of backup run history across the whole fleet.

## Scope decisions (from brainstorming)

- **Covers backup runs only.** The other automations in this app (the alert evaluator, the daily update scanner) don't keep a historical run log today — they only keep latest-state snapshots. Building run-history for those is explicitly out of scope; this closes the specific, already-flagged gap around backup runs.
- **No backend changes.** `GET /api/backup-runs` (`routes/backups.js`) already has no role gate and already accepts an optional `limit` with no required `serverId`/`instance` — calling it with just `?limit=N` already returns the most recent runs across every server. This is a pure UI feature.
- **Lives in the Operations Center's existing Activity tab**, not a new dedicated center/nav item. Operations Center is already the "meaningful activity across the fleet" hub; a new "Automation runs" section is added below the existing session-activity timeline (`eventsLog`, which is client-side/this-browser-session-only) — the two are visually distinct sections in the same tab, not merged into one list, since they're different kinds of data (ephemeral session events vs. persisted server-side run records).
- **No filters, no pagination.** Just the most recent N runs across the fleet (reusing the existing `limit` query param), matching how the existing session-activity timeline elsewhere in this app already caps itself to a small recent list rather than offering a full filterable browser (that's what the per-instance Backups dialog and, for a different kind of history, the Audit Center already provide).

## Architecture

**UI only**, in `public/app.js`:
- Extend `renderCenterActivity()` (the function that populates `#center-activity` for the Operations Center) to also fetch `GET /api/backup-runs?limit=20` and render a second section below the existing session-timeline, following the SAME visual conventions the per-instance Backups dialog's `loadBackupRuns()` already establishes (failed runs get the `error` class, others `muted`; timestamp truncated to `YYYY-MM-DD HH:MM:SS`).
- Each row additionally resolves and shows the **server name** (via the existing `servers` array, `servers.find((s) => s.id === r.serverId)?.name || r.serverId`) and the **instance name** (`r.instance`) — fields the per-instance dialog's rendering doesn't need to show since they're already implied by dialog context, but a fleet-wide view must show explicitly.
- Fetch failure degrades the same way every other center-panel fetch in this app already does: an inline "Unable to load" message in that section, not a blocking error for the rest of the tab.

## Testing

- String-assertion UI test (mirroring this codebase's established convention for `public/app.js` UI features) confirming `renderCenterActivity` fetches `/api/backup-runs` and renders server-name resolution, failed-run styling, and the graceful-failure message.
