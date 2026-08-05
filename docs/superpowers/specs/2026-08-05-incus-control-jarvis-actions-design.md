# Incus Control — Jarvis Actions (Phase 1) — Design

## Context

Jarvis Chat (shipped `:v67`) stays strictly at AI-safety-model stage 1 (`PRODUCT_VISION.md`): read-only, answering questions from a server-assembled fleet snapshot, never claiming to perform actions. The user now wants Jarvis to actually perform Incus administration tasks — starting with listing/inspecting instances and creating containers/VMs.

This is squarely `PRODUCT_VISION.md`'s **Milestone 6, "Approved AI Actions"** (structured action plans, permission checks, human confirmation before execution, action audit trail, policy controls) and directly implements `MANIFESTO.md` principle 4, "Explain before executing," and principle 5, "Safety is never hidden." This spec covers only the FIRST phase of that milestone — deliberately scoped down from "everything Jarvis could eventually do."

## Scope decisions (from brainstorming)

- **All mutating actions require an explicit preview + approval step.** No "just execute" mode. This is a firm requirement, not a toggle — it directly implements `PRODUCT_VISION.md`'s "The assistant must never silently perform destructive infrastructure changes."
- **Mechanism: a text-embedded structured directive, not native provider tool-calling.** Jarvis's system prompt instructs it to emit a fenced ` ```jarvis-action ` JSON block when it wants to read specific data or propose a write; the server parses this out of the reply. This continues the same design choice already made for the fleet snapshot (one consistent code path across Anthropic/OpenAI/Gemini/Ollama, no per-provider function-calling integration), at the cost of relying on the model reliably following the format — mitigated by strict server-side validation and graceful degradation to "no directive found" on anything malformed.
- **Phase 1 tool set:**
  - Reads (execute immediately, no approval — read-only, same data any role can already see elsewhere in the UI): `list_instances` (per server), `get_instance` (one instance's detail).
  - Writes (always preview + approve): `create_instance` (container or VM, one tool with a `type` field).
  - Explicitly DEFERRED to a later phase: start/stop/restart, delete, snapshots, network/storage/profile management, and any read tool beyond the two above.
- **Approval is session-scoped and role-checked at execution time**, not just at proposal time: a pending action must be approved by the SAME authenticated session that proposed it, and that session must satisfy the role the direct API already requires (operator) at the moment of approval — not just when it was proposed.

## Architecture

**System prompt extension.** `JARVIS_PERSONA` (in `routes/assistant.js`) gains instructions describing the two directive kinds and their exact JSON shapes (see below), and explicitly reiterates: reads happen automatically and their results are shown to you before you answer; writes are NEVER executed automatically — you are proposing them for a human to approve.

**Directive shapes** (a single fenced ` ```jarvis-action ` block, JSON body):
```json
{"type": "read", "tool": "list_instances", "server": "tardis-lab"}
{"type": "read", "tool": "get_instance", "server": "tardis-lab", "instance": "myapp"}
{"type": "write", "tool": "create_instance", "server": "tardis-lab", "spec": { "name": "myapp", "type": "container", "image": "images:debian/12", "profiles": ["default"] }}
```
`server` is matched by name against the registry (same names already shown in the fleet snapshot, so the model has them in context). `spec` for `create_instance` is validated through the SAME `buildCreateSpec`/validation path the existing Create-dialog route already uses — Jarvis cannot propose a shape that route wouldn't also accept.

**New pure module, `lib/assistantDirective.js`**: `parseDirective(replyText) -> {directive, visibleText} | {directive: null, visibleText: replyText}` — extracts the fenced block (if present) and strictly validates its shape (`type`/`tool`/known-field presence); anything malformed is treated as "no directive," and the reply's own visible prose (with the fence stripped, if one was present but invalid) is still shown, never a hard error.

**Read-tool loop** (in the `POST /api/assistant/chat` handler, `routes/assistant.js`): after `chat({messages, system})` returns, if `parseDirective(...)` finds a `type:"read"` directive, the server executes it via existing client methods (reusing `client.listInstances()`/`projectInstance`, the same code `routes/instances.js` already calls — no duplicated logic), appends the result as a new message in the conversation (`role:'user'`, a clearly-labeled synthetic "tool result" content string), and calls `chat(...)` again. Capped at **3 round-trips per user turn** — hitting the cap returns whatever visible text Jarvis last produced, with a note appended that the answer may be incomplete, rather than hanging or looping.

**Write-action pending store, `lib/pendingActionStore.js`**: an in-memory (not persisted — deliberately ephemeral, mirroring this app's existing short-lived ticket pattern used for console/log-follow WebSocket auth) `Map<actionId, {userId, spec, serverId, tool, createdAt, expiresAt}>` with a short TTL (5 minutes). `create(entry) -> id`, `get(id)`, `consume(id)` (get + delete atomically), a periodic sweep for expired entries (matching the existing ticket store's cleanup pattern).

**When a `type:"write"` directive is found**: the server does NOT execute it. It validates the `spec` through the existing create-instance validation (reusing the route's own spec-building/validation function directly, not re-implementing it — a validation failure here means Jarvis proposed something invalid, surfaced back to Jarvis as a synthetic error result so it can retry or explain, exactly like a read-tool result), stores the validated action in `pendingActionStore` keyed to the requesting session's user id, and returns a distinct response shape to the client: `{reply, pendingAction: {id, tool, description, spec}}` instead of the plain `{reply}` used today (`pendingAction` is `null`/absent on ordinary turns and on read-only turns — no shape change for the common case).

**New route, `POST /api/assistant/actions/:id/approve`** (any authenticated role — the role check happens inside, not at the route-gate level, so a non-operator gets a clear 403 from the SAME code path the direct create route already uses, not a generic "forbidden"): `consume(id)` from the pending store; 404/expired if missing; 403 (via the existing `requireRole`-equivalent check) if the CURRENT session isn't operator-or-above OR isn't the same user id that proposed it; on success, calls the exact same instance-creation logic the direct `POST /api/servers/:id/instances` route uses (extracted into a reusable function if it isn't already, not duplicated); the created instance's audit-log entry flows through the EXISTING generic mutation audit middleware — no new logging path.

**New route, `POST /api/assistant/actions/:id/reject`** (any authenticated role, same session-ownership check as approve minus the role check — rejecting doesn't need operator privileges): `consume(id)`, discard, respond `{ok:true}`.

## UI

The chat panel's message renderer gains a second bubble TYPE: when a chat response includes `pendingAction`, an **action card** is rendered instead of (or alongside) the plain assistant-text bubble — a distinct visual treatment (not just styled text) showing the human-readable `description` and the raw `spec` in a collapsed/expandable detail, with **Approve** and **Reject** buttons. Approve calls `POST /api/assistant/actions/:id/approve`; on success, the card updates in place to show the outcome (created instance name/link, or the error if creation failed after approval) and the buttons are removed (a resolved action card can't be approved twice — also enforced server-side via `consume`). Reject calls the reject route and the card updates to a plain "declined" state.

## Error handling

- Malformed/unparseable directive → treated as absent; visible text (if any) still shown.
- Read-tool execution failure (e.g. server unreachable) → the error is fed back to Jarvis as the "tool result" (clearly marked as an error, not real data) so its next reply can explain the failure in plain language, rather than the route itself failing.
- Write-tool spec validation failure → same pattern: fed back to Jarvis as an error result, giving it a chance to correct/re-propose or explain why it can't, rather than silently dropping the request.
- Expired/already-consumed action id at approval/reject time → clear `{error:'this proposal has expired or was already resolved'}`, `404`/`410`-style response — never a silent no-op.
- Approval role check failure → the SAME 403 shape the direct create-instance route already produces (reusing its role-check logic, not inventing new copy).
- Round-trip cap hit → the last visible text is returned with an appended note that the answer may be incomplete; this is never a hard failure.

## Testing

- `lib/assistantDirective.js`: unit tests for valid read/write directives, malformed JSON, missing fields, absent block, and a block alongside surrounding prose (visible text extraction).
- Read-tool execution (in the chat route or a small helper it calls): tests with injected fake clients covering success, unreachable-server, and the round-trip cap.
- `lib/pendingActionStore.js`: unit tests for create/get/consume/expiry, including consume-twice being a no-op the second time.
- `POST /api/assistant/actions/:id/approve`: role-gate test (operator required, session-ownership required), expired/missing-id test, success test reusing an injected fake of the same instance-creation function the direct route uses (confirming it's the SAME function, not a reimplementation — e.g. by asserting the fake was called with the exact spec Jarvis proposed).
- `POST /api/assistant/actions/:id/reject`: session-ownership test, success test.
- Chat route: extended tests confirming a write directive produces `pendingAction` instead of executing anything, and a read directive triggers exactly one (or the capped number of) additional `chat(...)` call(s) with the tool result folded in.
- UI string-assertion tests for the action-card rendering, Approve/Reject wiring, and the resolved-state update, matching this codebase's established style.
