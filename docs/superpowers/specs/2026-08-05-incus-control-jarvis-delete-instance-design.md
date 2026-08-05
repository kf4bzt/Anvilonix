# Incus Control — Jarvis `delete_instance` Write Tool — Design

## Context

Jarvis now has full snapshot lifecycle (list/create/delete/restore) and instance power control (start/stop/restart), but cannot delete an instance itself. This is the most destructive tool yet in Jarvis's toolset — it destroys the instance AND all its snapshots permanently, unlike `delete_snapshot` (loses one recovery point) or `restore_snapshot` (reversible via another restore). It must go through the same human-approval flow as every other write tool, with a description that makes the full blast radius explicit.

## Scope decisions (from brainstorming)

- **Reuses the exact stop-if-running-then-delete logic the direct UI route already has** (`routes/instances.js`'s `DELETE /api/servers/:serverId/instances/:name`, currently inline: `getInstance` → if `status === 'Running'`, `instanceAction(name, 'stop', {force:true})` swallowing an "already stopped" race → `deleteInstance(name)`), extracted into a new shared function so both the direct route and Jarvis's approve dispatch call the SAME code — Jarvis genuinely cannot propose behavior the direct UI wouldn't also produce, matching `create_instance`'s existing `buildCreateSpec` precedent for shared write logic.
- **No pre-validation that the instance exists** — mirrors every other instance/snapshot write tool: a bad name fails at approval time with Incus's own real error.
- **Approval-card description is stronger than `delete_snapshot`'s terser wording**, explicitly naming the loss of snapshots: `Delete instance "myapp" on tardis-lab — this permanently destroys the instance and all its snapshots`.
- **Out of scope**: no "skip auto-stop" option, no bulk/multi-instance deletion.

## Architecture

**New shared function, `lib/deleteInstance.js`'s `deleteInstanceWithStop(client, name)`**: extracted verbatim from `routes/instances.js`'s current inline logic (same comments, same "already stopped" race-swallowing behavior) — `async function deleteInstanceWithStop(client, name) { const inst = await client.getInstance(name); if (inst && inst.status === 'Running') { try { await client.instanceAction(name, 'stop', { force: true }); } catch (err) { if (!/already stopped/i.test((err && err.message) || '')) throw err; } } return client.deleteInstance(name); }`. `routes/instances.js`'s existing `DELETE .../instances/:name` route is updated to call this function instead of its inline logic — zero behavior change, verified byte-identical outcome, matching how `buildCreateSpec` was extracted from `routes/instances.js` for `create_instance` without changing the direct Create dialog's behavior.

**Directive shape** (one new recognized shape):
```json
{"type": "write", "tool": "delete_instance", "server": "tardis-lab", "instance": "myapp"}
```

**`lib/assistantDirective.js`'s `validate()`** gains one new branch requiring non-empty `server` and `instance` strings — identical shape to `get_instance`/the power-action tools.

**`routes/assistant.js`'s write-directive handling** gains one more branch alongside the existing ones: `description = describeDeleteInstanceAction(directive.instance, server.name)`; ticket `kind: 'delete_instance'`, `{userId, serverId, instance, description}`.

**`POST /api/assistant/actions/:id/approve`** gains one more branch in its `data.kind` dispatch: `await deleteInstanceWithStop(client, data.instance); return res.status(200).json({ ok: true, name: data.instance });` (`200`, no resource created — same convention as `delete_snapshot`/`restore_snapshot`/the power-action tools).

**System prompt** (`JARVIS_ACTION_INSTRUCTIONS`) gains one more directive description, explicitly stating the snapshot-loss consequence so Jarvis only proposes this when the human clearly wants full removal — same spirit as `restore_snapshot`'s existing warning clause.

## UI

No new UI work — the existing generic action-card rendering already renders whatever `pendingAction.description` string the server sends.

## Error handling

- Unknown server → same tool-error-and-continue pattern already used for every other write directive.
- Nonexistent instance, or any other Incus-side failure at approval time → surfaces through the exact same approve-route error handling every other write kind already has (no special-casing needed) — `deleteInstanceWithStop` re-throws anything that isn't the specific "already stopped" race it's designed to swallow.
- Expired/already-consumed ticket → unchanged, same shared handling.

## Testing

- `lib/deleteInstance.js`: unit tests for `deleteInstanceWithStop` — running instance (stops then deletes), already-stopped instance (deletes directly, no stop call), the "already stopped" race swallowed during the stop attempt (proceeds to delete anyway), and a genuine stop failure (re-thrown, delete never attempted).
- `routes/instances.js`: existing delete-instance tests continue to pass unmodified (regression check that the extraction didn't change direct-route behavior).
- `lib/assistantDirective.js`: unit tests for the new shape — valid, missing `server`, missing `instance`.
- `routes/assistant.js` chat-route tests: a `delete_instance` directive produces a `pendingAction` with the snapshot-loss-warning description and does NOT call `deleteInstanceWithStop` before approval; unknown server produces a tool-error round-trip.
- `POST /api/assistant/actions/:id/approve` tests: a `kind:'delete_instance'` ticket calls the shared `deleteInstanceWithStop` (verified via an injected fake client, confirming the running-instance auto-stop path is exercised) and returns `200`.
