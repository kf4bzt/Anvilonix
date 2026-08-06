# Migrate Pre-Flight Gating — Design Spec

## Problem

The "Ceph Storage Overview" foundation (shipped `:v91`) added `GET /api/servers/:serverId/ceph/health`, but nothing in the app uses that data yet to protect against unsafe actions. The existing live-migration action ("Move…" row-menu item → `#move-dialog` → `#move-go` button, `public/app.js`'s `openMove`/`doMove`, `POST /api/servers/:id/instances/:name/move`) has zero pre-flight validation today — it fires unconditionally and only reports failure after Incus/Ceph already rejected or hung on it. This sub-project closes that gap for live migration specifically (see "Out of scope" for why snapshots are excluded).

## Scope decisions (from brainstorming)

- **Migration only, not snapshots.** Ceph RBD snapshots are near-instant copy-on-write metadata operations, not data-moving operations — they don't share live migration's hung-task risk. Gating snapshot creation on the same threshold would block a safe, cheap operation for no real benefit.
- **No true "flapping" detection.** A node/OSD "flapping" (repeatedly going up/down) requires observing state change over time; `GET /ceph/health` only reports a single point-in-time snapshot. This sub-project does not add time-based tracking — it treats "any OSD currently down or not-in" as the practical proxy signal. A node that's actively flapping will very likely show as down at any given check anyway.
- **Conservative block threshold.** Because the health endpoint's `pgs.activeClean` is already computed (in the shipped foundation) as "0 unless overall status is HEALTH_OK", there's no way to distinguish a trivial `HEALTH_WARN` (e.g. clock skew) from a risky one using currently-available data. Rather than pretend otherwise, the block rule treats anything short of fully healthy as unsafe: any Ceph status other than `HEALTH_OK`, any OSD down/not-in, an unreachable Ceph endpoint, or a failure to even fetch health all block migration.
- **Check timing: on dialog open, not on menu render.** `openMove()` fetches health once per dialog open (not on every row-menu open, which would add latency to a UI element opened frequently per-instance). This keeps the check fresh without a new polling loop.
- **UI-only enforcement for this sub-project.** The `POST /move` route is unchanged; only the button is disabled. This matches the original ask ("the UI should disable the Migrate button") and this codebase's existing pattern for similar guardrails (the evacuation warning is a `confirm()` dialog, not a server-side block). Server-side enforcement is a reasonable fast-follow once the health thresholds have been validated against a real Ceph cluster — shipping a hard API-level block on still-unverified best-effort health data is a bigger commitment than disabling a button.
- **No gating when Ceph isn't configured for the server.** The block rule only activates when the server's `GET /ceph/health` reports `configured: true`; a server with no Ceph attached behaves exactly as it does today (no change).

## Block rule

Evaluated fresh each time `#move-dialog` opens, only when `configured: true`:

| Condition | Result |
|---|---|
| The `GET /ceph/health` request itself fails (network error, non-2xx) | **Block** — "couldn't verify Ceph health" |
| `reachable: false` | **Block** — shows the reported error |
| `overallStatus !== 'HEALTH_OK'` | **Block** — shows the reported status |
| `osds.up < osds.total` or `osds.in < osds.total` | **Block** — shows the down/out count |
| None of the above | Allowed |

## Architecture

A new pure function, `cephMigrationBlock(health)`, in `public/app.js`, takes the (possibly `null`, on fetch failure) `GET /ceph/health` response shape and returns `{ blocked: boolean, reason: string }` per the table above — `reason` is empty when `blocked` is `false`. `openMove(name)` (currently: populate the target-member `<select>`, set `#move-msg`, wire `#move-go`'s click handler, show the dialog) is extended: after populating the target select, it fetches `GET /api/servers/${currentServer}/ceph/health` (catching a rejected fetch and passing `null` to `cephMigrationBlock`, which the "fetch itself fails" row above already covers as a block), applies `cephMigrationBlock`, and if `blocked`, disables `#move-go` and replaces `#move-msg`'s text with the reason instead of the existing "Move X to another member…" copy. If not blocked, `#move-go` is explicitly re-enabled and the existing message is shown — this matters because the dialog's DOM state persists between opens, so a previous block state must not leak into an unrelated later open.

## Error handling

No new server-side error paths — this sub-project makes no backend changes. Client-side, a failed health fetch is caught and treated as a block per the table above, never left as an unhandled promise rejection or a silently-still-enabled button.

## Testing

No frontend test harness exists in this codebase (confirmed across the two prior features this session) — frontend behavior is verified via `test/static.test.js` markup-string assertions plus live/manual checks, not jsdom. For this sub-project specifically:

- `cephMigrationBlock(health)` is a small pure function with no DOM dependency — it CAN be unit-tested directly with `node:test`, unlike the DOM-wiring code around it. Add `test/cephMigrationBlock.test.js` covering all five rows of the block-rule table (not-configured passthrough, fetch-failure-as-null, unreachable, non-OK status, OSD down/not-in, and the fully-healthy allow case).
- No new markup is added (the existing `#move-go`/`#move-msg` elements are reused, just their state/text is changed at runtime), so no new `test/static.test.js` assertions are needed.
- Live verification is limited to confirming the no-Ceph-configured passthrough still works correctly against the real "Incus Cluster" server (which has no Ceph attached) — the actual blocking behavior cannot be live-tested until a real Ceph cluster with a real health signal exists, the same accepted limitation carried over from the foundation this builds on.
