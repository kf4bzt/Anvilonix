# Jarvis `start_instance` / `stop_instance` / `restart_instance` Write Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `start_instance`, `stop_instance`, and `restart_instance` as three more write tools Jarvis can propose, using the exact same approve/reject ticket flow already shipped for the existing five write tools.

**Architecture:** Three new directive shapes validated in `lib/assistantDirective.js`; three new branches in `routes/assistant.js`'s write-directive handler and `POST /api/assistant/actions/:id/approve`'s `kind`-based dispatch, reusing the already-existing `client.instanceAction(name, action)` method.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- All three tools are write tools — NEVER executed automatically. Always produce a `pendingAction` ticket requiring `POST /api/assistant/actions/:id/approve` (operator role + session ownership, both already enforced at that route, unchanged by this plan).
- `stop_instance` is always graceful — no `force` field in the directive, never passes `force:true` to `client.instanceAction`.
- No pre-validation that the instance exists — mirrors `create_snapshot`/`delete_snapshot`/`restore_snapshot`'s treatment: a nonexistent instance fails at approval time with Incus's own real error.
- Approve-route responses for all three new kinds use HTTP `200` (not `201`) — no resource is created, same convention as `delete_snapshot`/`restore_snapshot`.
- `description` strings are always SERVER-GENERATED from validated directive data, never LLM prose.
- One shared `describeInstancePowerAction(action, instanceName, serverName)` helper, not three near-duplicate functions.
- No new UI work — the existing action-card rendering already renders whatever `pendingAction.description` string the server sends.
- Out of scope: no `force` option, no `freeze`/`unfreeze`, no `timeout` customization.

---

### Task 1: Wire `start_instance`, `stop_instance`, `restart_instance` into directive validation, the write-directive handler, and the approve route

**Files:**
- Modify: `incus-control/lib/assistantDirective.js:17-67` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, a new `describeInstancePowerAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.instanceAction(name, action, opts = {})` from `lib/incusClient.js` (already exists, called with no `opts` here — i.e. `client.instanceAction(data.instance, 'start')` etc., using the method's own defaults for `force`/`timeout`).
- Produces: `parseDirective(replyText)` now also returns, for valid blocks: `{ directive: { type: 'write', tool: 'start_instance'|'stop_instance'|'restart_instance', server, instance }, visibleText }`. Pending-action tickets for these three kinds carry `{ kind: 'start_instance'|'stop_instance'|'restart_instance', userId, serverId, instance, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `restore_snapshot`-related tests):

```javascript
test('a valid start_instance write directive is parsed', () => {
  const reply = 'Starting it up.\n```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'start_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Starting it up.');
});

test('a start_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"start_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid stop_instance write directive is parsed', () => {
  const reply = 'Stopping it.\n```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'stop_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Stopping it.');
});

test('a stop_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"stop_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid restart_instance write directive is parsed', () => {
  const reply = 'Restarting it.\n```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'restart_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Restarting it.');
});

test('a restart_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"restart_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});
```

- [ ] **Step 2: Run the directive tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 6 new tests fail because `validate()` doesn't recognize any of the three tools yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add three new branches in `validate()` immediately after the existing `restore_snapshot` branch (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'start_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'start_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'stop_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'stop_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'restart_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'restart_instance', server: parsed.server, instance: parsed.instance };
  }
```

The full `validate()` function should now read (for reference — the only change is the three new blocks inserted after the `restore_snapshot` branch):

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
  if (parsed.type === 'write' && parsed.tool === 'start_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'start_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'stop_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'stop_instance', server: parsed.server, instance: parsed.instance };
  }
  if (parsed.type === 'write' && parsed.tool === 'restart_instance') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'write', tool: 'restart_instance', server: parsed.server, instance: parsed.instance };
  }
  return null;
}
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 6 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js`. First, three chat-route tests confirming a proposal is issued and nothing is executed before approval — add these near the existing `restore_snapshot`-related chat test:

```javascript
test('POST /api/assistant/chat proposes a start_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Starting it up.\n```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'start myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Starting it up.');
  assert.equal(res.body.pendingAction.description, 'Start instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});

test('POST /api/assistant/chat proposes a stop_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Stopping it.\n```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'stop myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Stop instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});

test('POST /api/assistant/chat proposes a restart_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Restarting it.\n```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restart myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Restart instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});
```

Second, three approve-route dispatch tests — add these near the existing `restore_snapshot` approve test:

```javascript
test('POST /api/assistant/actions/:id/approve dispatches a start_instance ticket to client.instanceAction with (instance, "start") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'start myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp', instance: 'myapp' });
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'start' });
});

test('POST /api/assistant/actions/:id/approve dispatches a stop_instance ticket to client.instanceAction with (instance, "stop") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'stop myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'stop' });
});

test('POST /api/assistant/actions/:id/approve dispatches a restart_instance ticket to client.instanceAction with (instance, "restart") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restart myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'restart' });
});
```

- [ ] **Step 6: Run the chat/approve tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 6 new tests fail because `routes/assistant.js` doesn't dispatch any of the three tools yet (the write-directive branch falls through to the `create_instance` path, which reads `directive.spec.name` — undefined for these directives; the approve route has no matching `data.kind` case).

- [ ] **Step 7: Implement the `describeInstancePowerAction` function**

In `incus-control/routes/assistant.js`, add one new function immediately after the existing `describeRestoreSnapshotAction` function:

```javascript
function describeInstancePowerAction(action, instanceName, serverName) {
  const verb = action.charAt(0).toUpperCase() + action.slice(1);
  return `${verb} instance "${instanceName}" on ${serverName}`;
}
```

- [ ] **Step 8: Implement the write-directive handler branches**

In `incus-control/routes/assistant.js`, inside the `POST /api/assistant/chat` route's `if (directive.type === 'write') { ... }` block, add three new branches immediately after the existing `if (directive.tool === 'restore_snapshot') { ... }` block (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'start_instance' || directive.tool === 'stop_instance' || directive.tool === 'restart_instance') {
          const action = directive.tool.replace('_instance', '');
          const description = describeInstancePowerAction(action, directive.instance, server.name);
          const id = getPendingActionTickets().issue({ kind: directive.tool, userId: req.session.userId, serverId: server.id, instance: directive.instance, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

- [ ] **Step 9: Implement the approve-route dispatch branches**

In `incus-control/routes/assistant.js`, inside `POST /api/assistant/actions/:id/approve`, add one new branch immediately after the existing `if (data.kind === 'restore_snapshot') { ... }` block (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'start_instance' || data.kind === 'stop_instance' || data.kind === 'restart_instance') {
      const action = data.kind.replace('_instance', '');
      await client.instanceAction(data.instance, action);
      return res.status(200).json({ ok: true, name: data.instance, instance: data.instance });
    }
```

- [ ] **Step 10: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the three new write tools. Replace the existing string entirely with this (only change: three new shapes inserted right after `restore_snapshot`'s description and before the `"For \"create_instance\", \"spec\" may also include..."` sentence):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; or {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 11: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 12 new ones.

- [ ] **Step 12: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (594 + 12 new = 606).

- [ ] **Step 13: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): start_instance, stop_instance, restart_instance write tools — Jarvis can now propose instance power-state changes, approved via the same ticket flow as the other write tools"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (606 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against a REAL TEST instance created specifically for this verification (power-cycling is reversible but still an operational action — don't test against real workloads):
1. Create a fresh test instance via the direct API (starts running by default).
2. Ask Jarvis to stop it. Confirm the `pendingAction` description reads `Stop instance "<name>" on <server>`. Approve it (`200`). Confirm via `GET /api/servers/:serverId/instances/:name` that its status is `Stopped`.
3. Ask Jarvis to start it. Approve it (`200`). Confirm status is `Running`.
4. Ask Jarvis to restart it. Approve it (`200`). Confirm status is `Running` afterward (allow a moment for the restart to complete).
5. Delete the test instance entirely (cleanup — this was created solely for this verification).
6. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `start_instance`/`stop_instance`/`restart_instance` write tools shipped on `:vNN` — three more write tools, same approve/reject ticket flow as the other five, `stop_instance` always graceful (no force option). Note the shared `describeInstancePowerAction` helper (one function, not three near-duplicates) and that all three dispatch through the pre-existing `client.instanceAction`.
