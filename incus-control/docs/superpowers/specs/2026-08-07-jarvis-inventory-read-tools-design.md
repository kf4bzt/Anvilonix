# Jarvis Confidence/Updates/Backups Read Tools — Design Spec

## Problem

`PRODUCT_VISION.md`'s M5 roadmap names "natural-language inventory queries" as a remaining item. Investigation before brainstorming this phase found that Jarvis chat (built out across M6) already substantially provides this: it has read tools for instances, snapshots, images, networks, storage pools, profiles, and cluster membership, plus a fleet-wide snapshot (reachability, running/total counts, confidence score, worst storage pool, active alerts) baked into every conversation's system prompt. Plain questions like "what's running on X" or "list stopped instances" already work today.

What Jarvis genuinely cannot answer, because the data simply isn't exposed to its read-tool dispatcher even though the app already computes it elsewhere: per-instance confidence factor breakdowns (the "Why this score?" data already shown in the instance drawer), update/image-freshness status (the Updates center's data), and backup history/schedule for an instance. This phase closes that specific, verified gap.

## Scope decisions (from brainstorming)

- **Three new read tools, no new routes, no new UI.** `get_confidence`, `get_updates` (both server-scoped, mirroring `list_networks`/`list_storage_pools`/`list_profiles`), and `get_backups` (server + instance, mirroring `list_snapshots`). All execute immediately — no human approval, since they're read-only, same as every existing Jarvis read tool.
- **Reuse existing computation, never reimplement.** `get_confidence` calls the exact same `evaluateServerConfidence` function `GET /api/servers/:serverId/confidence` already calls. `get_updates` filters the exact same fleet-wide `updatesStore.snapshot()` `GET /api/updates` already returns down to the requested server. `get_backups` calls the exact same `client.listBackups`/`normalizeBackup`/`backupStore.getSchedule` the existing backup routes already use.
- **No new UI surface.** Jarvis's chat UI already renders whatever a read tool's JSON result becomes in the model's prose/table response — the three prior read-tool phases (network/storage/profile, image/cluster) added zero frontend code, and this phase follows the same precedent.
- **Two new threaded dependencies**: `getUpdatesStore` and `getBackupStore`, added to `assistantRoutes(...)`'s signature and `executeReadTool`'s parameter bag — following the exact precedent `fetchRemoteImages` set when `search_remote_images` needed a dependency beyond `getServerStore`/`clientFactory`. Both stores already exist in `server.js` (`updatesStore`, `backupStore`) and are already threaded into other routes the same way, so this is a mechanical, low-risk addition.
- **`JARVIS_ACTION_INSTRUCTIONS` prompt string gains three more tool descriptions**, appended alongside the existing read-tool descriptions, verified byte-for-byte against the plan the same way every prior addition to this string has been (a discipline this project has followed since the string was first introduced, after an earlier session caught a real transcription slip this way).

## Architecture

**Backend only.** `routes/assistant.js`'s `executeReadTool(directive, {getServerStore, clientFactory, fetchRemoteImages, getUpdatesStore, getBackupStore})` gains three new `if (directive.tool === ...)` branches:

- `get_confidence`: `{type:"read", tool:"get_confidence", server:"<server name>"}` → looks up the server's guest-updates slice from `getUpdatesStore().snapshot()` (same as `confidenceRoutes` does), calls `evaluateServerConfidence(client, server.name, guestUpdatesByInstance)`, returns `{infrastructure, workloads}` unchanged.
- `get_updates`: `{type:"read", tool:"get_updates", server:"<server name>"}` → calls `getUpdatesStore().snapshot()` once, returns `{daemon: snap.daemon[server.id] ?? null, images: snap.images[server.id] ?? {}, guestUpdates: snap.guestUpdates[server.id] ?? {}}` — the fleet-wide snapshot filtered down to the one server, so the model only sees data relevant to the question asked.
- `get_backups`: `{type:"read", tool:"get_backups", server:"<server name>", instance:"<instance name>"}` → calls `client.listBackups(directive.instance)` (mapped through the existing `normalizeBackup`, same as the direct backup-list route) and `getBackupStore().getSchedule(server.id, directive.instance)` in parallel, returns `{backups: [...], schedule: {...} | null}`.

`lib/overview.js`'s `evaluateServerConfidence` and `lib/backup.js`'s `normalizeBackup` are imported directly into `routes/assistant.js` (pure functions, no injection needed — matching how `normalizeSnapshot`/`normalizeNetwork`/etc. are already imported directly there).

`server.js`'s existing `assistantRoutes(...)` call gains two new arguments: `getUpdatesStore: () => updatesStore, getBackupStore: () => backupStore` — both variables already exist at that point in `server.js` and are already passed the same way to `updateRoutes`/`backupRoutes`/`confidenceRoutes`.

## Error handling

Identical to every existing read tool: the whole `executeReadTool` body is already wrapped in a single `try/catch` that returns `{error: ...}` on any failure (unreachable server, etc.) — no new error-handling code needed for the three additions. An unknown server name is already caught before dispatch (the existing `if (!server) return {error: ...}` guard at the top of the function covers all read tools, these included).

## Testing

- Unit tests for each of the three new `executeReadTool` branches, following the existing test file's conventions for the prior read tools (fake `clientFactory`/`getServerStore`, and now fake `getUpdatesStore`/`getBackupStore` returning canned data) — asserting the returned shape matches what the direct HTTP routes already return for the same inputs, and that an unreachable/erroring server still returns `{error: ...}`, not a thrown exception.
- The `JARVIS_ACTION_INSTRUCTIONS` string addition is verified by a byte-for-byte diff against the plan's prescribed text, same discipline as every prior addition to this string — not by a new automated test (this string has never had dedicated test coverage; its correctness is verified by the review process, matching established practice).
- Live verification (via `kubectl port-forward`, no browser automation available): ask Jarvis chat real questions that require each of the three new tools ("why does workload X have a low confidence score", "is server Y running an outdated Incus version", "what backups exist for instance Z") against the real cluster, and confirm the responses reflect genuine data rather than a hallucinated or refused answer.
