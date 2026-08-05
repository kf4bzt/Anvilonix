# Incus Control — Jarvis `delete_snapshot` / `restore_snapshot` Write Tools — Design

## Context

Jarvis can now propose new snapshots (`create_snapshot`, `:v80`) and see existing ones (`list_snapshots`, `:v81`), but has no way to delete or restore them. Both are mutating operations on existing infrastructure — deleting a snapshot is irreversible, restoring one overwrites the instance's current state — so both must go through the same human-approval flow already shipped for `create_instance`/`create_snapshot`, never auto-executed.

## Scope decisions (from brainstorming)

- **Two separate write tools**, `delete_snapshot` and `restore_snapshot`, each mirroring the existing write-tool mechanism exactly: a directive Jarvis emits, a server-issued pending-action ticket, an operator-role + session-ownership gated `POST /api/assistant/actions/:id/approve`, never auto-executed.
- **No pre-validation that the named snapshot actually exists** — the directive requires non-empty `server`/`instance`/`snapshot` strings only. A wrong or nonexistent snapshot name fails at approval time with Incus's own real error, mirroring how `create_snapshot` already treats a possibly-nonexistent instance (no extra existence-check call, no new validation logic).
- **`restore_snapshot`'s approval-card description includes an explicit consequence warning** ("this overwrites the instance's current state") since restoring is more consequential than a plain delete or create — the approving human sees the risk spelled out, not just the action name. `delete_snapshot`'s description stays terse/symmetric with the existing `create_snapshot`/`create_instance` descriptions.
- **Both reuse existing, already-implemented client methods**: `client.deleteSnapshot(name, snap)` and `client.restoreSnapshot(name, snap)` (`lib/incusClient.js`) — both exist today, unused by any Jarvis path until this feature.
- **Out of scope**: no confirmation-of-existence read-back before proposing, no bulk/multi-snapshot operations.

## Architecture

**Directive shapes** (two more recognized shapes inside the same single fenced ` ```jarvis-action ` block):
```json
{"type": "write", "tool": "delete_snapshot", "server": "tardis-lab", "instance": "myapp", "snapshot": "before-upgrade"}
{"type": "write", "tool": "restore_snapshot", "server": "tardis-lab", "instance": "myapp", "snapshot": "before-upgrade"}
```

**`lib/assistantDirective.js`'s `validate()`** gains two new branches, each requiring non-empty `server`, `instance`, and `snapshot` strings — structurally identical to each other, differing only in `tool` name and the returned object's `tool` field.

**`routes/assistant.js`'s write-directive handling** (`POST /api/assistant/chat`) gains two more branches alongside the existing `create_snapshot` branch, inside the same `if (directive.type === 'write')` block, after the shared server lookup:
- `delete_snapshot`: build `description = describeDeleteSnapshotAction(directive.instance, directive.snapshot, server.name)`; issue a ticket with `kind: 'delete_snapshot'`, `{userId, serverId, instance, snapshot, description}`.
- `restore_snapshot`: build `description = describeRestoreSnapshotAction(directive.instance, directive.snapshot, server.name)` (includes the consequence-warning clause); issue a ticket with `kind: 'restore_snapshot'`, `{userId, serverId, instance, snapshot, description}`.

Both new `describe*Action` functions are server-generated from validated directive data only, matching the existing property that approval-card text is never LLM prose.

**`POST /api/assistant/actions/:id/approve`** gains two more branches in its existing `data.kind` dispatch:
- `'delete_snapshot'`: `await client.deleteSnapshot(data.instance, data.snapshot); res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });` (200, not 201 — nothing is created, matching REST convention; `create_instance`/`create_snapshot` use 201 because they create a resource, delete does not).
- `'restore_snapshot'`: `await client.restoreSnapshot(data.instance, data.snapshot); res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });` (200 for the same reason — nothing new is created).

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS`) gains two more directive descriptions, same style/place as the existing four, describing when each is appropriate and reiterating that both require approval and restore overwrites current state.

## UI

No new UI work — the existing generic action-card rendering already renders whatever `pendingAction.description` string the server sends, with no tool-specific assumptions.

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other write directive.
- Nonexistent snapshot, or any other Incus-side failure at approval time → surfaces as whatever error `client.deleteSnapshot`/`client.restoreSnapshot` throws, through the exact same approve-route error handling the other two write kinds already have (no special-casing needed).
- Expired/already-consumed ticket at approve/reject time → unchanged, same shared handling.

## Testing

- `lib/assistantDirective.js`: unit tests for both new shapes — valid, missing `server`/`instance`/`snapshot` for each.
- `routes/assistant.js` chat-route tests: a `delete_snapshot` directive and a `restore_snapshot` directive each produce a `pendingAction` with the correct description (confirming the restore warning text is present) and do NOT call the client method before approval; unknown server produces a tool-error round-trip for both.
- `POST /api/assistant/actions/:id/approve` tests: a `kind:'delete_snapshot'` ticket calls `client.deleteSnapshot` with the exact `(instance, snapshot)` arguments and returns 200; a `kind:'restore_snapshot'` ticket calls `client.restoreSnapshot` with the exact arguments and returns 200; existing `create_instance`/`create_snapshot` approval tests remain a pure regression.
