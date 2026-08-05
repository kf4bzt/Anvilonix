# Jarvis `delete_instance` Write Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `delete_instance` as a write tool Jarvis can propose, sharing the exact stop-if-running-then-delete logic the direct UI's delete route already has, approved via the same ticket flow as every other write tool.

**Architecture:** Extract the direct UI's inline stop-then-delete logic into a new shared `lib/deleteInstance.js`; wire a new directive shape into `lib/assistantDirective.js` and `routes/assistant.js`, dispatching to the shared function on approval.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Jarvis's `delete_instance` MUST use the exact same stop-if-running-then-delete logic as the direct UI's delete route — extracted into one shared function, not duplicated. The direct route's existing behavior must be a pure regression (its existing tests pass unmodified).
- No pre-validation that the instance exists — a bad name fails at approval time with Incus's own real error.
- Approval-card description explicitly names the loss of snapshots: `Delete instance "<name>" on <server> — this permanently destroys the instance and all its snapshots`.
- Approve-route response uses HTTP `200` (not `201`) — no resource created.
- `description` strings are always SERVER-GENERATED from validated directive data, never LLM prose.
- No new UI work.
- Out of scope: no "skip auto-stop" option, no bulk/multi-instance deletion.

---

### Task 1: Extract `deleteInstanceWithStop` into a shared module

**Files:**
- Create: `incus-control/lib/deleteInstance.js`
- Modify: `incus-control/routes/instances.js:96-111` (the `DELETE .../instances/:name` route)
- Test: `incus-control/test/deleteInstance.test.js`

**Interfaces:**
- Produces: `deleteInstanceWithStop(client, name) -> Promise<result>` where `client` is an object with `getInstance(name)`, `instanceAction(name, action, opts)`, `deleteInstance(name)` methods (the same shape `clientFactory(...)` already produces elsewhere in this codebase). Stops a `Running` instance first (force, swallowing an "already stopped" race), then deletes. Re-throws any other stop failure without attempting delete. This is what Task 3's approve-route dispatch will call.

- [ ] **Step 1: Write the failing tests**

Create `incus-control/test/deleteInstance.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';

test('deleteInstanceWithStop stops a running instance first, then deletes', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web', status: 'Running' }),
    instanceAction: async (n, a, o) => { calls.push(['action', n, a, o.force]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'web');
  assert.deepEqual(calls, [['action', 'web', 'stop', true], ['delete', 'web']]);
});

test('deleteInstanceWithStop does not stop an already-stopped instance', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web', status: 'Stopped' }),
    instanceAction: async () => { calls.push('action'); return {}; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'web');
  assert.deepEqual(calls, [['delete', 'web']]);
});

test('deleteInstanceWithStop tolerates a stale Running status: stop reports already-stopped, delete still runs', async () => {
  let deleted = false;
  const client = {
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('The instance is already stopped'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'k');
  assert.equal(deleted, true);
});

test('deleteInstanceWithStop re-throws a stop failure that is NOT already-stopped, and never attempts delete', async () => {
  let deleted = false;
  const client = {
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('permission denied'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  };
  await assert.rejects(() => deleteInstanceWithStop(client, 'k'), /permission denied/);
  assert.equal(deleted, false);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/deleteInstance.test.js`
Expected: FAIL — `Cannot find module '../lib/deleteInstance.js'`

- [ ] **Step 3: Write the implementation**

Create `incus-control/lib/deleteInstance.js`:

```javascript
// Shared by the direct UI's delete-instance route and Jarvis's delete_instance
// write tool, so both produce identical behavior — Jarvis cannot propose
// anything the direct route wouldn't also do. Extracted verbatim from what
// was previously inline in routes/instances.js.
export async function deleteInstanceWithStop(client, name) {
  // Incus refuses to delete a running instance; stop it first so delete works regardless of state.
  const inst = await client.getInstance(name);
  if (inst && inst.status === 'Running') {
    // An OCI/app container whose process has exited can still report status "Running"
    // while Incus already considers it stopped, so force-stop throws "already stopped".
    // That's fine — it IS stopped — so swallow that and proceed to delete. Re-throw
    // anything else (e.g. a genuinely un-stoppable instance).
    try {
      await client.instanceAction(name, 'stop', { force: true });
    } catch (err) {
      if (!/already stopped/i.test((err && err.message) || '')) throw err;
    }
  }
  return client.deleteInstance(name);
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd incus-control && node --test test/deleteInstance.test.js`
Expected: PASS, 4/4

- [ ] **Step 5: Update the direct route to use the shared function**

In `incus-control/routes/instances.js`, add an import after the existing `import { buildCreateSpec } from '../lib/createInstanceSpec.js';` line:

```javascript
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';
```

Replace the `DELETE .../instances/:name` route body (currently the block starting `router.delete('/api/servers/:serverId/instances/:name', operator, asyncHandler(async (req, res) => {` through its matching `}));`, which contains the inline stop-then-delete logic) with:

```javascript
  router.delete('/api/servers/:serverId/instances/:name', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await deleteInstanceWithStop(c, req.params.name));
  }));
```

- [ ] **Step 6: Run the existing instance-route tests to confirm the extraction is a pure regression**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: PASS — the 4 existing delete-instance tests (`'delete stops a running instance first, then deletes'`, `'delete does not stop an already-stopped instance'`, `'delete tolerates a stale Running status...'`, `'delete still surfaces a stop failure that is NOT already-stopped'`) all still pass unmodified, proving the extraction changed nothing about direct-route behavior.

- [ ] **Step 7: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (606 + 4 new = 610).

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add lib/deleteInstance.js routes/instances.js test/deleteInstance.test.js
git commit -m "refactor(incus-control): extract deleteInstanceWithStop from the direct delete-instance route into a shared function"
```

---

### Task 2: Wire `delete_instance` into directive validation, the write-directive handler, and the approve route

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, a new `describeDeleteInstanceAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `deleteInstanceWithStop(client, name)` from Task 1 (`lib/deleteInstance.js`).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'write', tool: 'delete_instance', server, instance }, visibleText }`. Pending-action tickets for this kind carry `{ kind: 'delete_instance', userId, serverId, instance, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `restart_instance`-related tests):

```javascript
test('a valid delete_instance write directive is parsed', () => {
  const reply = 'I will remove it.\n```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'delete_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'I will remove it.');
});

test('a delete_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"delete_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});
```

- [ ] **Step 2: Run the directive tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — both new tests fail because `validate()` doesn't recognize `delete_instance` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the existing `restart_instance` branch (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'delete_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'delete_instance', server: parsed.server, instance: parsed.instance };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 2 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js`. First, a chat-route test — add this near the existing `restart_instance`-related chat test:

```javascript
test('POST /api/assistant/chat proposes a delete_instance write directive with a description warning about lost snapshots', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I will remove it.\n```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteInstance: async (name) => { deleteCalls.push(name); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I will remove it.');
  assert.equal(res.body.pendingAction.description, 'Delete instance "myapp" on tardis-lab — this permanently destroys the instance and all its snapshots');
  assert.equal(deleteCalls.length, 0);
});
```

Second, an approve-route dispatch test — add this near the existing `restart_instance` approve test:

```javascript
test('POST /api/assistant/actions/:id/approve dispatches a delete_instance ticket to deleteInstanceWithStop (via the shared function, stopping a running instance first) and returns 200', async () => {
  const calls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', status: 'Running' }),
    instanceAction: async (n, a, o) => { calls.push(['action', n, a, o.force]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp' });
  // Proves the approve dispatch goes through the SAME deleteInstanceWithStop logic
  // (auto-stop-if-running), not a bare client.deleteInstance(name) call.
  assert.deepEqual(calls, [['action', 'myapp', 'stop', true], ['delete', 'myapp']]);
});
```

- [ ] **Step 6: Run the chat/approve tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — both new tests fail because `routes/assistant.js` doesn't dispatch `delete_instance` yet.

- [ ] **Step 7: Implement the `describeDeleteInstanceAction` function**

In `incus-control/routes/assistant.js`, add one new import after the existing `import { snapshotName } from '../lib/snapshotName.js';` line:

```javascript
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';
```

Add one new function immediately after the existing `describeInstancePowerAction` function:

```javascript
function describeDeleteInstanceAction(instanceName, serverName) {
  return `Delete instance "${instanceName}" on ${serverName} — this permanently destroys the instance and all its snapshots`;
}
```

- [ ] **Step 8: Implement the write-directive handler branch**

In `incus-control/routes/assistant.js`, inside the `POST /api/assistant/chat` route's `if (directive.type === 'write') { ... }` block, add a new branch immediately after the existing `if (directive.tool === 'start_instance' || ...)` block (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'delete_instance') {
          const description = describeDeleteInstanceAction(directive.instance, server.name);
          const id = getPendingActionTickets().issue({ kind: 'delete_instance', userId: req.session.userId, serverId: server.id, instance: directive.instance, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

- [ ] **Step 9: Implement the approve-route dispatch branch**

In `incus-control/routes/assistant.js`, inside `POST /api/assistant/actions/:id/approve`, add a new branch immediately after the existing `if (data.kind === 'start_instance' || ...)` block (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'delete_instance') {
      await deleteInstanceWithStop(client, data.instance);
      return res.status(200).json({ ok: true, name: data.instance });
    }
```

- [ ] **Step 10: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new write tool. Replace the existing string entirely with this (only change: one new shape inserted right after `restart_instance`'s description and before the `"For \"create_instance\", \"spec\" may also include..."` sentence):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 11: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 12: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (610 + 4 new = 614).

- [ ] **Step 13: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): delete_instance write tool — Jarvis can now propose permanently deleting an instance, via the same stop-then-delete logic and approval flow as the direct UI"
```

---

### Task 3: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (614 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against a REAL TEST instance created specifically for this verification (this is the most destructive tool yet — never test against a real workload). Prefer an image with a real init/service that stays running (e.g. the cached local `docker.io/library/nginx` OCI image or similar, per the lesson from the prior power-action verification that a bare Alpine base can self-exit) so the auto-stop path is genuinely exercised:
1. Create a fresh test instance (running).
2. Ask Jarvis to delete it. Confirm the `pendingAction` description reads `Delete instance "<name>" on <server> — this permanently destroys the instance and all its snapshots`.
3. Approve it via `POST /api/assistant/actions/:id/approve`. Confirm `200`.
4. Confirm via `GET /api/servers/:serverId/instances` that the instance is genuinely gone (not just stopped).
5. Clean up the throwaway admin exactly as in every prior verification. (No instance cleanup needed — deletion IS the verification.)

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `delete_instance` write tool shipped on `:vNN` — the most destructive tool in Jarvis's toolset, sharing the exact `deleteInstanceWithStop` logic (extracted from the direct UI's delete route) so Jarvis can't produce behavior the direct UI wouldn't also produce. Approval-card description explicitly warns about permanent loss of the instance and all its snapshots. Note that Jarvis's action surface is now feature-complete for basic instance/snapshot lifecycle management: create/delete/start/stop/restart instances, create/delete/restore/list snapshots.
