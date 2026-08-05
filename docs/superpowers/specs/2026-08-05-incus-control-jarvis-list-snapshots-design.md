# Incus Control — Jarvis `list_snapshots` Read Tool — Design

## Context

Jarvis Actions Phase 1 gave Jarvis two read tools (`list_instances`, `get_instance`) and, as of the `create_snapshot` write tool (shipped `:v80`), the ability to propose new snapshots. It still has no way to see EXISTING snapshots on an instance — that read capability was explicitly out of scope for the `create_snapshot` design. This spec adds `list_snapshots` as a third read tool, mirroring `list_instances`/`get_instance`'s existing shape and behavior exactly.

## Scope decisions (from brainstorming)

- **Executes immediately, no approval** — a read tool, matching `list_instances`/`get_instance` (read-only, same data any role can already see elsewhere in the UI via `GET /api/servers/:serverId/instances/:name/snapshots`).
- **Directive requires both `server` and `instance`**, same two required fields as `get_instance`.
- **Reuses the existing `normalizeSnapshot`** (`lib/snapshot.js`) for the returned shape (`{name, createdAt, stateful, expiresAt}`) — no new formatting logic.
- **No recovery-metadata** (purpose/label/milestone/notes, backed by `getRecoveryMetadataStore`) — same exclusion `create_snapshot` already made; plain Incus snapshot data only.
- **No new error handling** — a nonexistent instance surfaces Incus's own real error text through the existing `e.expose` mechanism already wrapping `executeReadTool`, exactly as it does for `list_instances`/`get_instance` today.

## Architecture

**Directive shape** (a fourth recognized shape inside the same single fenced ` ```jarvis-action ` block):
```json
{"type": "read", "tool": "list_snapshots", "server": "tardis-lab", "instance": "myapp"}
```

**`lib/assistantDirective.js`'s `validate()`** gains a fourth branch: `type==='read' && tool==='list_snapshots'` requires non-empty `server` and `instance` strings — identical shape/validation to the existing `get_instance` branch, just a different tool name.

**`routes/assistant.js`'s `executeReadTool`** gains a new branch for `directive.tool === 'list_snapshots'`: looks up the server (same "unknown server" pattern already used), calls `client.listSnapshots(directive.instance)` (the same client method `routes/snapshots.js`'s direct route already calls), maps each result through `normalizeSnapshot`, and returns the array. This sits inside the SAME try/catch that already wraps `list_instances`/`get_instance`'s Incus calls, so a nonexistent instance or unreachable server surfaces through the existing `{ error: e.expose ? e.message : 'unable to reach that server' }` path with no new code.

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS` in `routes/assistant.js`) gains a fourth read-tool description, same style/place as `list_instances`/`get_instance`.

## UI

No UI changes — read tools have never had any UI-visible surface beyond the chat reply text itself (unlike write tools' approval cards).

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other directive.
- Nonexistent instance, or any other Incus-side failure → surfaces via the existing `e.expose` catch, no special-casing needed (identical to how `get_instance` already handles a bad instance name via Incus's own response, just reached through a direct `listSnapshots` call here instead of a client-side filter).

## Testing

- `lib/assistantDirective.js`: unit tests for the new `list_snapshots` shape — valid, missing `server`, missing `instance`.
- `routes/assistant.js` chat-route tests: a `list_snapshots` directive returns the expected normalized snapshot array in the tool result and folds it into a coherent final reply; an unreachable/erroring `listSnapshots` call surfaces as a tool error, not a route failure.
