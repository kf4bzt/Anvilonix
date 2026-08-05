# Incus Control — Jarvis `start_instance` / `stop_instance` / `restart_instance` Write Tools — Design

## Context

Jarvis can now propose instance creation and full snapshot lifecycle (create/delete/restore), but has no way to change an instance's power state. Unlike snapshot restore/delete, start/stop/restart are reversible — but per this app's whole AI-safety design, every mutation Jarvis proposes still goes through the same human-approval flow, no exceptions carved out for this feature.

## Scope decisions (from brainstorming)

- **Three separate write tools** (`start_instance`, `stop_instance`, `restart_instance`), one per verb, matching this codebase's established one-tool-per-verb convention (`create_instance`, `create_snapshot`, `delete_snapshot`, `restore_snapshot` are all separate tools, never a single action-field tool).
- **`stop_instance` is always graceful** — no `force` field in the directive, never passes `force:true` to `client.instanceAction`. A human who genuinely needs a forced stop still has the direct UI for that; Jarvis's action surface stays at the safer default.
- **All three REQUIRE human approval**, identical to every other write tool — no exception for these being lower-risk than delete/restore. Never auto-executed.
- **No pre-validation that the instance exists** — mirrors `create_snapshot`/`delete_snapshot`/`restore_snapshot`'s treatment: a nonexistent instance fails at approval time with Incus's own real error, no new existence-check call.
- **Out of scope**: no `force` option, no `freeze`/`unfreeze` (not requested), no `timeout` customization (uses `client.instanceAction`'s existing default).

## Architecture

**Directive shapes** (three new recognized shapes inside the same single fenced ` ```jarvis-action ` block):
```json
{"type": "write", "tool": "start_instance", "server": "tardis-lab", "instance": "myapp"}
{"type": "write", "tool": "stop_instance", "server": "tardis-lab", "instance": "myapp"}
{"type": "write", "tool": "restart_instance", "server": "tardis-lab", "instance": "myapp"}
```

**`lib/assistantDirective.js`'s `validate()`** gains three new branches, each requiring non-empty `server` and `instance` strings — structurally identical to `get_instance`/`list_snapshots`'s existing shape, differing only in `type`/`tool`.

**`routes/assistant.js`'s write-directive handling** gains three more branches alongside the existing snapshot write branches, inside the same `if (directive.type === 'write')` block, after the shared server lookup:
- `start_instance`: `description = describeInstancePowerAction('start', directive.instance, server.name)`; ticket `kind: 'start_instance'`, `{userId, serverId, instance, description}`.
- `stop_instance`: same shape, `kind: 'stop_instance'`.
- `restart_instance`: same shape, `kind: 'restart_instance'`.

One shared `describeInstancePowerAction(action, instanceName, serverName)` helper (not three near-duplicate functions) returns e.g. `Start instance "myapp" on tardis-lab` / `Stop instance "myapp" on tardis-lab` / `Restart instance "myapp" on tardis-lab` — capitalizing the action verb.

**`POST /api/assistant/actions/:id/approve`** gains three more branches in its existing `data.kind` dispatch, each calling `await client.instanceAction(data.instance, <action>)` (no `force`/`timeout` options passed — uses the client method's existing defaults) and responding `200` (not `201` — no resource created, same convention as `delete_snapshot`/`restore_snapshot`).

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS`) gains three more directive descriptions, same style/place as the existing six.

## UI

No new UI work — the existing generic action-card rendering already renders whatever `pendingAction.description` string the server sends.

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other write directive.
- Nonexistent instance, or any other Incus-side failure at approval time (e.g. instance already running when start is approved) → surfaces as whatever error `client.instanceAction` throws, through the exact same approve-route error handling every other write kind already has.
- Expired/already-consumed ticket → unchanged, same shared handling.

## Testing

- `lib/assistantDirective.js`: unit tests for all three new shapes — valid, missing `server`, missing `instance`, for each tool.
- `routes/assistant.js` chat-route tests: one directive per tool produces a `pendingAction` with the correct description and does NOT call `client.instanceAction` before approval; unknown server produces a tool-error round-trip.
- `POST /api/assistant/actions/:id/approve` tests: one ticket per kind calls `client.instanceAction` with the exact `(instance, action)` arguments and returns `200`; existing write-tool approval tests remain a pure regression.
