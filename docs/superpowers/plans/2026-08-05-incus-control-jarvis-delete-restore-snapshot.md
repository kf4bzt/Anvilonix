# Jarvis `delete_snapshot` / `restore_snapshot` Write Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `delete_snapshot` and `restore_snapshot` as two more write tools Jarvis can propose, using the exact same approve/reject ticket flow already shipped for `create_instance`/`create_snapshot`.

**Architecture:** Two new directive shapes validated in `lib/assistantDirective.js`; two new branches in `routes/assistant.js`'s write-directive handler and `POST /api/assistant/actions/:id/approve`'s `kind`-based dispatch, reusing the already-existing (currently unused by Jarvis) `client.deleteSnapshot`/`client.restoreSnapshot` methods.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Both tools are write tools — NEVER executed automatically. Always produce a `pendingAction` ticket requiring `POST /api/assistant/actions/:id/approve` (operator role + session ownership, both already enforced at that route, unchanged by this plan).
- No pre-validation that the named snapshot actually exists — the directive requires non-empty `server`/`instance`/`snapshot` strings only. A wrong/nonexistent snapshot name fails at approval time with Incus's own real error (no new existence-check call, no new validation logic).
- `restore_snapshot`'s approval-card description MUST include an explicit consequence warning: `"this overwrites the instance's current state"`. `delete_snapshot`'s description stays terse, symmetric with the existing `create_snapshot`/`create_instance` descriptions (no warning clause).
- Approve-route responses for both new kinds use HTTP `200` (not `201`) — neither creates a resource, unlike `create_instance`/`create_snapshot` which do use `201`.
- `description` strings are always SERVER-GENERATED from validated directive data, never LLM prose — matching the existing property of every write tool.
- No new UI work — the existing action-card rendering already renders whatever `pendingAction.description` string the server sends.
- Out of scope: no confirmation-of-existence read-back before proposing, no bulk/multi-snapshot operations.

---

### Task 1: Wire `delete_snapshot` and `restore_snapshot` into directive validation, the write-directive handler, and the approve route

**Files:**
- Modify: `incus-control/lib/assistantDirective.js:17-59` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, two new `describe*Action` functions, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.deleteSnapshot(name, snap)` and `client.restoreSnapshot(name, snap)` from `lib/incusClient.js` (both already exist, unused by any Jarvis path until this task).
- Produces: `parseDirective(replyText)` now also returns, for valid blocks: `{ directive: { type: 'write', tool: 'delete_snapshot', server, instance, snapshot }, visibleText }` and `{ directive: { type: 'write', tool: 'restore_snapshot', server, instance, snapshot }, visibleText }`. Pending-action tickets for these two kinds carry `{ kind: 'delete_snapshot'|'restore_snapshot', userId, serverId, instance, snapshot, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `create_snapshot`-related tests):

```javascript
test('a valid delete_snapshot write directive is parsed', () => {
  const reply = 'I can remove that.\n```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'delete_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
  assert.equal(result.visibleText, 'I can remove that.');
});

test('a delete_snapshot directive missing server, instance, or snapshot is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","instance":"myapp","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const noSnapshot = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.equal(parseDirective(noSnapshot).directive, null);
});

test('a valid restore_snapshot write directive is parsed', () => {
  const reply = 'I can restore that.\n```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'restore_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
  assert.equal(result.visibleText, 'I can restore that.');
});

test('a restore_snapshot directive missing server, instance, or snapshot is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","instance":"myapp","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const noSnapshot = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.equal(parseDirective(noSnapshot).directive, null);
});
```

- [ ] **Step 2: Run the directive tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 4 new tests fail because `validate()` doesn't recognize either tool yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add two new branches in `validate()` immediately after the existing `create_snapshot` branch (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'delete_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'delete_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (parsed.type === 'write' && parsed.tool === 'restore_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'restore_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
```

The full `validate()` function should now read (for reference — the only change is the two new blocks inserted after the `create_snapshot` branch):

```javascript
function validate(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed.type === 'read' && parsed.tool === 'list_instances') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_instances', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'get_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'get_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_snapshots') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'list_snapshots', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_instance') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!isNonEmptyString(spec.name)) return null;
    if (spec.type !== 'container' && spec.type !== 'virtual-machine') return null;
    if (!isNonEmptyString(spec.image) && !isNonEmptyString(spec.imageFingerprint)) return null;
    if ('profiles' in spec && !isStringArray(spec.profiles)) return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    const cleanSpec = { name: spec.name, type: spec.type };
    if (isNonEmptyString(spec.image)) cleanSpec.image = spec.image;
    if (isNonEmptyString(spec.imageFingerprint)) cleanSpec.imageFingerprint = spec.imageFingerprint;
    if (spec.profiles) cleanSpec.profiles = spec.profiles;
    if (spec.cpu) cleanSpec.cpu = spec.cpu;
    if (spec.memory) cleanSpec.memory = spec.memory;
    return { type: 'write', tool: 'create_instance', server: parsed.server, spec: cleanSpec };
  }
  if (parsed.type === 'write' && parsed.tool === 'create_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    const spec = parsed.spec;
    if (spec !== undefined && (typeof spec !== 'object' || spec === null)) return null;
    if (spec && 'name' in spec && !isNonEmptyString(spec.name)) return null;
    const cleanSpec = {};
    if (spec && isNonEmptyString(spec.name)) cleanSpec.name = spec.name;
    return { type: 'write', tool: 'create_snapshot', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
  if (parsed.type === 'write' && parsed.tool === 'delete_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'delete_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  if (parsed.type === 'write' && parsed.tool === 'restore_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance) || !isNonEmptyString(parsed.snapshot)) return null;
    return { type: 'write', tool: 'restore_snapshot', server: parsed.server, instance: parsed.instance, snapshot: parsed.snapshot };
  }
  return null;
}
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js`. First, two chat-route tests confirming a proposal is issued and nothing is executed before approval — add these near the existing `create_snapshot`-related chat tests:

```javascript
test('POST /api/assistant/chat proposes a delete_snapshot write directive as a pendingAction instead of executing it', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can remove that.\n```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteSnapshot: async (name, snap) => { deleteCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete the before-upgrade snapshot on myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can remove that.');
  assert.equal(res.body.pendingAction.description, 'Delete snapshot "before-upgrade" of myapp on tardis-lab');
  assert.equal(deleteCalls.length, 0);
});

test('POST /api/assistant/chat proposes a restore_snapshot write directive with an explicit consequence warning in the description', async () => {
  const restoreCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can restore that.\n```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ restoreSnapshot: async (name, snap) => { restoreCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restore myapp to before-upgrade' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Restore instance "myapp" to snapshot "before-upgrade" on tardis-lab — this overwrites the instance\'s current state');
  assert.equal(restoreCalls.length, 0);
});
```

Second, two approve-route dispatch tests — add these near the existing `create_snapshot` approve test:

```javascript
test('POST /api/assistant/actions/:id/approve dispatches a delete_snapshot ticket to client.deleteSnapshot and returns 200', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteSnapshot: async (name, snap) => { deleteCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete before-upgrade on myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(deleteCalls.length, 1);
  assert.deepEqual(deleteCalls[0], { name: 'myapp', snap: 'before-upgrade' });
});

test('POST /api/assistant/actions/:id/approve dispatches a restore_snapshot ticket to client.restoreSnapshot and returns 200', async () => {
  const restoreCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ restoreSnapshot: async (name, snap) => { restoreCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restore myapp to before-upgrade' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(restoreCalls.length, 1);
  assert.deepEqual(restoreCalls[0], { name: 'myapp', snap: 'before-upgrade' });
});
```

- [ ] **Step 6: Run the chat/approve tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 4 new tests fail because `routes/assistant.js` doesn't dispatch either tool yet (the write-directive branch falls through to the `create_instance` path, which reads `directive.spec.name` — undefined for these directives — producing wrong behavior; the approve route has no `delete_snapshot`/`restore_snapshot` case in its `data.kind` dispatch).

- [ ] **Step 7: Implement the `describe*Action` functions**

In `incus-control/routes/assistant.js`, add two new functions immediately after the existing `describeSnapshotAction` function:

```javascript
function describeDeleteSnapshotAction(instanceName, snapName, serverName) {
  return `Delete snapshot "${snapName}" of ${instanceName} on ${serverName}`;
}

function describeRestoreSnapshotAction(instanceName, snapName, serverName) {
  return `Restore instance "${instanceName}" to snapshot "${snapName}" on ${serverName} — this overwrites the instance's current state`;
}
```

- [ ] **Step 8: Implement the write-directive handler branches**

In `incus-control/routes/assistant.js`, inside the `POST /api/assistant/chat` route's `if (directive.type === 'write') { ... }` block, add two new branches immediately after the existing `if (directive.tool === 'create_snapshot') { ... }` block (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'delete_snapshot') {
          const description = describeDeleteSnapshotAction(directive.instance, directive.snapshot, server.name);
          const id = getPendingActionTickets().issue({ kind: 'delete_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshot: directive.snapshot, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
        if (directive.tool === 'restore_snapshot') {
          const description = describeRestoreSnapshotAction(directive.instance, directive.snapshot, server.name);
          const id = getPendingActionTickets().issue({ kind: 'restore_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshot: directive.snapshot, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

- [ ] **Step 9: Implement the approve-route dispatch branches**

In `incus-control/routes/assistant.js`, inside `POST /api/assistant/actions/:id/approve`, add two new branches immediately after the existing `if (data.kind === 'create_snapshot') { ... }` block (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'delete_snapshot') {
      await client.deleteSnapshot(data.instance, data.snapshot);
      return res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });
    }
    if (data.kind === 'restore_snapshot') {
      await client.restoreSnapshot(data.instance, data.snapshot);
      return res.status(200).json({ ok: true, name: data.snapshot, instance: data.instance });
    }
```

- [ ] **Step 10: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the two new write tools. Replace the existing string entirely with this (only change: two new shapes inserted right after `create_snapshot`'s description and before the `"For \"create_instance\", \"spec\" may also include..."` sentence):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); or {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 11: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 8 new ones.

- [ ] **Step 12: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (586 + 8 new = 594).

- [ ] **Step 13: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): delete_snapshot and restore_snapshot write tools — Jarvis can now propose removing or restoring snapshots, approved via the same ticket flow as create_instance/create_snapshot"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (594 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against a REAL TEST instance created specifically for this verification (not an existing instance with real data — restore/delete are destructive):
1. Create a fresh test instance and take a snapshot of it via the direct API (or ask Jarvis via `create_snapshot`, then approve).
2. Ask Jarvis to delete that snapshot. Confirm the response includes a `pendingAction` whose description reads `Delete snapshot "<name>" of <instance> on <server>`.
3. Approve it via `POST /api/assistant/actions/:id/approve`. Confirm `200` (not `201`).
4. Confirm the snapshot no longer exists via `GET /api/servers/:serverId/instances/:name/snapshots`.
5. Take a NEW snapshot of the test instance. Ask Jarvis to restore the instance to it. Confirm the `pendingAction` description includes "this overwrites the instance's current state".
6. Approve it. Confirm `200`.
7. Delete the test instance entirely (cleanup — this was created solely for this verification).
8. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `delete_snapshot`/`restore_snapshot` write tools shipped on `:vNN` — two more write tools alongside `create_instance`/`create_snapshot`, same approve/reject ticket flow, `restore_snapshot`'s approval card carries an explicit "overwrites current state" warning. Jarvis's snapshot capabilities are now complete: list, create, delete, restore.
