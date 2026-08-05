# Incus Control — Jarvis `create_snapshot` Write Tool — Design

## Context

Jarvis Actions Phase 1 (shipped `:v69`–`:v72`) gave Jarvis two read tools (`list_instances`, `get_instance`) and one write tool (`create_instance`), all via a text-embedded ` ```jarvis-action ` JSON directive, with every write requiring explicit human preview + approval through a short-lived server-side ticket. Snapshot creation was explicitly deferred to a later phase in that design. The user asked whether Jarvis can create snapshots; it can't yet. This spec adds `create_snapshot` as a second write tool, reusing the exact same directive/approve/reject mechanism.

## Scope decisions (from brainstorming)

- **Same approve/reject flow as `create_instance`** — a write directive is never executed automatically; it produces a `pendingAction` the human must approve via `POST /api/assistant/actions/:id/approve` (operator role + session ownership, both checked at approval time, matching the existing gate exactly).
- **Naming**: `spec.name` is optional in the directive. If Jarvis supplies one, it's validated with the existing `isValidSnapshotName` (`lib/snapshot.js`) — invalid names are rejected as a tool error, not silently corrected. If omitted, the server generates one via a new `snapshotName()` helper, timestamp-based (`snapshot-YYYYMMDD-HHMMSS`, UTC), mirroring `lib/backup.js`'s existing `backupName()` convention exactly.
- **Stateless only** — the tool never sets `stateful:true`. This matches the existing direct UI route (`routes/snapshots.js`'s `POST .../snapshots` always passes `stateful=false` today, regardless of request body), so Jarvis introduces no new capability surface beyond what a human clicking "snapshot" in the UI already gets.
- **Explicitly out of scope** (not requested, avoiding scope creep beyond this ask): no `list_snapshots` read tool, no delete/restore snapshot tools, no recovery-metadata (purpose/label/milestone/notes — a separate, richer UI-only concept backed by `getRecoveryMetadataStore`, unrelated to plain Incus snapshots).

## Architecture

**Directive shape** (a third recognized shape inside the same single fenced ` ```jarvis-action ` block used by all directives):
```json
{"type": "write", "tool": "create_snapshot", "server": "tardis-lab", "instance": "myapp", "spec": {"name": "before-upgrade"}}
```
`spec` may be `{}` or omit `name` entirely — see naming decision above. `server`/`instance` follow the same "must match a name already known from context" convention `get_instance` already uses.

**`lib/assistantDirective.js`'s `validate()`** gains a third branch: `type==='write' && tool==='create_snapshot'` requires non-empty `server` and `instance` strings; `spec`, if present, must be an object whose only recognized key is `name` (a string, when present) — anything else in `spec` is dropped, matching `create_instance`'s existing "clean spec" pattern (never pass unvalidated fields through).

**New pure helper, `lib/snapshotName.js`** (mirrors `lib/backup.js`'s `backupName(nowEpoch)` byte-for-byte in approach, just a different prefix): `snapshotName(nowEpoch = Date.now()) -> "snapshot-YYYYMMDD-HHMMSS"` (UTC). Kept as its own tiny module (not added to `lib/snapshot.js`) so it has the same isolated, trivially-testable shape as `backupName`.

**`routes/assistant.js` write-directive handling.** The existing `if (directive.type === 'write')` branch currently assumes `create_instance` unconditionally (builds `incusSpec`/`description` via `buildCreateSpec`/`describeCreateAction`, issues a ticket, returns `pendingAction`). This becomes a switch on `directive.tool`:
  - `create_instance`: unchanged, exactly as today.
  - `create_snapshot`: look up the server (same "unknown server" tool-error-and-continue pattern already used for reads); no instance-name-shape validation is needed beyond what the directive validator already enforced (unlike `create_instance`, there's no `isValidInstanceName` gate here — the instance is expected to already exist, and a nonexistent instance simply fails at approval time with Incus's own error, fed back through the normal approval-failure path); compute the final snapshot name (`directive.spec?.name || snapshotName()`), validate it via `isValidSnapshotName`; build a server-generated `description` (new `describeSnapshotAction(instanceName, snapName, serverName)` → `` Create snapshot "snap-name" of instance-name on server-name `` — same "never LLM prose" property `describeCreateAction` already has); issue a ticket via the SAME shared `getPendingActionTickets()` store, with an explicit `kind: 'create_snapshot'` field alongside `{userId, serverId, instance, snapshotName, description}`.

**Ticket `kind` field.** The ticket store itself (`lib/wsTickets.js`) is unchanged — its `data` payload is already opaque. What changes is that BOTH write kinds now stamp `kind` into their ticket data (`create_instance` tickets gain `kind: 'create_instance'` for symmetry, even though today only one kind exists), so the approve route can dispatch correctly. This is the one required change to the existing `create_instance` path — purely additive, no behavior change to what it does.

**`POST /api/assistant/actions/:id/approve`** currently does `peek` → ownership check → `consume` → `client.createInstance(data.spec)` unconditionally. It becomes: after `consume`, branch on `data.kind`:
  - `'create_instance'` (or absent, for defensive compatibility with any ticket that somehow lacks it): `client.createInstance(data.spec)`, response `{ok:true, name:data.spec.name}` — unchanged.
  - `'create_snapshot'`: `client.createSnapshot(data.instance, data.snapshotName, false)`, response `{ok:true, name:data.snapshotName, instance:data.instance}`.

The role gate (`requireRole('operator')`) and session-ownership check on `POST .../approve` are unchanged and apply identically to both kinds — a snapshot proposal is approved through the exact same gate a create-instance proposal is.

**`POST /api/assistant/actions/:id/reject`** needs no change — it only ever discards the ticket, never branches on its contents.

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS` in `routes/assistant.js`) gains a fourth directive description, same style/place as the existing three: describes the shape, states that `spec.name` is optional (Jarvis should omit it rather than invent a name unless the human specifies one or a clearly-appropriate one is obvious from context, e.g. "before-upgrade" when the human says they're about to upgrade something), and reiterates it's stateless-only (no `stateful` field exists to set).

## UI

No new UI work. The existing action-card rendering (built for `create_instance`, keyed off `pendingAction.description`/`id`, Approve/Reject buttons) is generic over the proposal's `description` text — it already renders whatever description string the server sends, with no `create_instance`-specific assumptions in the card itself. A snapshot proposal renders through the same card unchanged.

## Error handling

- Unknown server → same tool-error-and-continue pattern as today's read/write handling (fed back to Jarvis as `[Tool result]` so it can retry with the correct name).
- Invalid supplied snapshot name → tool error fed back to Jarvis (`{error:"invalid snapshot name"}`), giving it a chance to omit the name (falling back to auto-generation) or ask the human for a valid one.
- Nonexistent instance, or any other Incus-side failure at approval time (e.g. instance doesn't actually exist, snapshot name collides with an existing one) → surfaces as whatever error `client.createSnapshot` throws, through the exact same approve-route error handling `create_instance` approval already has (no special-casing needed — `asyncHandler` + the route's existing try/throw shape already covers this generically).
- Expired/already-consumed ticket at approve/reject time → unchanged, same `{error:'this proposal has expired or was already resolved'}` shape.

## Testing

- `lib/snapshotName.js`: unit tests for deterministic formatting given a fixed `nowEpoch`, mirroring `lib/backup.js`'s own `backupName` tests exactly in style.
- `lib/assistantDirective.js`: unit tests for the new `create_snapshot` shape — valid with/without `spec.name`, missing `server`/`instance`, non-string `spec.name`, extra unrecognized `spec` keys stripped.
- `routes/assistant.js` chat-route tests: a `create_snapshot` directive with an explicit name produces `pendingAction` with the expected description and does NOT call `client.createSnapshot` before approval; one without a name confirms the auto-generated name appears in the description; unknown server produces a tool-error round-trip, not a route failure.
- `POST /api/assistant/actions/:id/approve` tests: a `kind:'create_snapshot'` ticket calls `client.createSnapshot` with the exact `(instance, name, false)` arguments (confirming stateless, confirming it's the real client method, not a reimplementation); a `kind:'create_instance'` ticket still calls `client.createInstance` exactly as before (regression coverage for the dispatch change); role/ownership gate tests apply to a snapshot ticket exactly as they already do for an instance ticket.
- No new UI tests needed (no UI change) beyond confirming existing action-card tests still pass unmodified.
