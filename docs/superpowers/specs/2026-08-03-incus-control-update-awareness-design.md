# Incus Control — Update Awareness — Design

## Context

Milestone 4 (Operations) has three sub-projects left: update awareness, deployment templates, automation run history. This spec covers **update awareness**, chosen as the next one to build.

`lib/confidenceEngine.js` already carries an explicit placeholder for part of this:

```js
const maintenance = factor('maintenance', 6, 'Guest maintenance telemetry is not yet connected; partial credit is used.', 'Connect update and maintenance telemetry.', false);
```

This spec closes that gap, and adds two more update signals the user asked for: Incus daemon version drift, and image freshness.

## Scope

Three independent-but-related signals, delivered as three phases of one epic (same pattern as the earlier Backups & Retention epic):

1. **Incus daemon version awareness** — is each server/cluster member on a current `incusd`, and are cluster members consistent with each other?
2. **Guest OS package updates** — how many pending `apt`/`dnf`/`apk` upgrades does each running instance have?
3. **Image freshness** — was an instance built from an image that's now stale relative to the current remote catalog?

Out of scope (explicitly deferred): host OS updates on the physical/hypervisor machines (Incus Control has no access to that — it only talks to the Incus API), and any automatic remediation (this is visibility only, no auto-upgrade).

## Architecture

One new in-pod background worker, **`updateScanner`**, added alongside the existing `backupScheduler` and `alertEvaluator` (constructed in `createApp`, `.start()`ed only in the runtime block in `server.js`, same as the other two — never started under test).

- Ticks **daily**. Each tick runs all three checks below and writes results to a new cache store.
- New store: `lib/updatesStore.js` + `data/updates.json`, following the exact shape/pattern of `lib/alertStore.js`.
- New **Updates** center in the UI (nav item + `openCenter('updates')`), matching the existing Audit/Operations center pattern, reading from a new `GET /api/updates` aggregate route.
- Two of the three signals (daemon version, image freshness) are cheap and only ever run on the daily tick. The third (guest package updates) is the expensive one (requires exec into every running instance), so it additionally gets a **manual "Check now"** per-instance button for an on-demand refresh outside the daily schedule.

## Phase 1 — Incus daemon version

**Data:**
- Per server: `GET /1.0` → `environment.server_version`.
- Per cluster member (when the server is clustered): same call with `?target=<member>`.
- Latest upstream version: fetch once per tick from GitHub's release API (`https://api.github.com/repos/lxc/incus/releases/latest`, or the correct upstream repo — confirmed at implementation time), cached with the rest of the tick's results. This is a new outbound dependency (pod egress to api.github.com); no auth token needed at this scale (unauthenticated GitHub API rate limit is 60/hr, and this checks once/day from one IP).

**Logic (`lib/updateCheck.js`, pure functions, no I/O):**
- `compareVersions(a, b)` — semver-ish string compare (Incus versions are `MAJOR.MINOR` or `MAJOR.MINOR.PATCH`).
- `isOutdated(current, latest)` — true if `current < latest`.
- `hasVersionMismatch(memberVersions)` — true if a clustered server's members don't all report the same version.

**Alerting:** two new rules added to `lib/alertRules.js`, evaluated from the cached scan results (not a live call from the alert evaluator itself): `incus-outdated` and `incus-version-mismatch`. Same in-app feed + optional webhook delivery the existing 5 rules already use.

## Phase 2 — Image freshness

**Data:** No exec required. Incus copies image metadata into instance `config` at creation time and retains it for the life of the instance, independent of whether the source image is later pruned locally:
- `config['image.os']`, `config['image.release']`, `config['image.serial']` (build/version identifier), architecture, type.

These are already known to this codebase — `lib/instanceConfig.js`'s `PROTECTED_PREFIXES` already treats `image.*` as a protected (hidden-from-edit) config prefix, confirming these keys are present in the data model today.

**Logic (`lib/imageFreshness.js`, pure functions):**
- `isImageOutdated(instanceImageMeta, catalogEntry)` — compares `image.serial` (or equivalent) against the current remote catalog's entry matching the same os/release/arch/type, reusing the existing remote-catalog-fetch used by the image browser (`fetchRemoteImages` / `imageNormalize.js`'s conventions).
- Instances with no matching `image.*` config (built from a local fingerprint or OCI source) are **skipped** — "outdated" isn't a meaningful concept for those, per the scoping decision made during brainstorming.

**Surfacing:** Updates center table + an instance-drawer badge ("Image is N builds behind — current: `20260615`, available: `20260802`"). **Not** an alert condition — informational only, no urgency.

## Phase 3 — Guest OS package updates

**Data:** Non-interactive exec into each **running** instance (stopped instances are skipped entirely; this is the heaviest and most fallible of the three checks, so failures must degrade gracefully, not error the whole tick).

- Uses the non-interactive exec mode: `POST /1.0/instances/:name/exec` with `{ command, "wait-for-websocket": false, "record-output": true }` (distinct from the existing interactive/WebSocket exec path in `lib/incusExec.js`, which is built for the live console feature — this is a new, simpler one-shot exec helper).
- Output is retrieved via the operation's returned log-file paths, using the same log-file-fetch mechanism already used for console/log viewing (`getLogFile`/`callRaw` in `lib/incusClient.js`).
- Probe script (`lib/updateCheck.js` or a new `lib/guestUpdateProbe.js`): detects `apt-get`/`dnf`/`apk` in that order and runs the appropriate dry-run/count command. Unsupported/undetectable distros and VMs without a responding guest agent are recorded as **"unavailable"**, not an error.
- Per-tick, exec calls are rate-limited/sequenced (not fired at every running instance across every server simultaneously) to avoid hammering hosts — exact throttling mechanism decided at implementation time.

**Confidence engine integration:** this is the one that actually closes the existing placeholder. In `lib/confidenceEngine.js`, the `maintenance` factor changes from the current always-`available:false` stub to:
- 0 pending updates → full credit (6/6).
- Some pending → partial credit, scaled (exact curve decided at implementation time, consistent with how the `storage`/`resources` factors already scale).
- Unavailable (stopped, no agent, unsupported OS) → today's existing partial-credit fallback behavior, unchanged.

**Manual re-check:** `POST /api/servers/:serverId/instances/:name/check-updates` (operator role, matching the role used for other instance actions) triggers an immediate on-demand exec + cache update for that one instance, independent of the daily tick. Drives the "Check now" button in the instance drawer.

**Not an alert condition** — pending guest updates aren't an incident, just visibility.

## Data model

`data/updates.json` (via `lib/updatesStore.js`, same load/save pattern as `lib/alertStore.js`):

```json
{
  "latestIncusVersion": { "version": "6.5", "checkedAt": "..." },
  "daemon": {
    "<serverId>": { "checkedAt": "...", "version": "6.3", "members": { "<name>": "6.3" }, "outdated": true, "mismatched": false }
  },
  "images": {
    "<serverId>": {
      "<instanceName>": { "checkedAt": "...", "currentSerial": "20260615_...", "latestSerial": "20260802_...", "outdated": true }
    }
  },
  "guestUpdates": {
    "<serverId>": {
      "<instanceName>": { "checkedAt": "...", "pending": 7, "os": "ubuntu", "available": true }
    }
  }
}
```

## Routes

- `GET /api/updates` — aggregate across all servers, feeds the Updates center. Available to any authenticated role (read-only, no secrets).
- `POST /api/servers/:serverId/instances/:name/check-updates` — operator role, on-demand guest-update re-check for one instance.

## UI

- New **Updates** center (nav item, `openCenter('updates')`): summary cards (servers outdated, cluster version mismatches, images outdated, instances with pending guest updates) + one table per category — matching the existing center pattern (`renderOperationsCenter`, `loadAuditCenter`, etc. in `app.js`).
- Server/cluster view: small version badge (current vs. latest, or a mismatch flag).
- Instance drawer: image-freshness badge + guest-update pending count + "Check now" button.

## Error handling

- GitHub API unreachable/rate-limited on a given tick → daemon-version data simply doesn't refresh that day; last-known cached values stay displayed with their `checkedAt` timestamp so staleness is visible. No crash, no alert-spam.
- Exec into a guest fails or times out (agent down, network blip, unsupported shell) → that instance's entry is recorded `available: false`, not retried within the same tick, doesn't block scanning the rest of the fleet.
- Remote catalog fetch for image-freshness fails → same graceful degradation as the existing image-browser remote-fetch error handling.

## Testing

Consistent with the rest of the codebase:
- Pure-logic unit tests, no I/O: `lib/updateCheck.js` (version compare, mismatch detection), `lib/imageFreshness.js` (serial compare) — table-driven, mirroring `alertRules.test.js`.
- API tests with a fake client factory and a stubbed GitHub-fetch function (injected, not a real network call in tests — following the existing `fetchRemoteImages`-style injection pattern already used for image routes).
- String-assertion UI tests for the new Updates center markup and the instance-drawer additions, mirroring `profile-ui.test.js` / `resource-center-ui.test.js`.
