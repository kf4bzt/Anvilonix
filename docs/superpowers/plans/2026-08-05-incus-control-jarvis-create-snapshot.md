# Jarvis `create_snapshot` Write Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `create_snapshot` as a second write tool Jarvis can propose, using the exact same directive/approve/reject flow already shipped for `create_instance`.

**Architecture:** A third directive shape validated in `lib/assistantDirective.js`; a new pure `lib/snapshotName.js` helper for auto-generated names; `routes/assistant.js`'s write-directive handling and `POST /api/assistant/actions/:id/approve` both gain a dispatch on a new `kind` field stamped into the pending-action ticket, so the one shared ticket store now serves two write kinds.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Snapshots are **always stateless** — never pass `stateful:true` to `client.createSnapshot`, matching the existing direct UI route (`routes/snapshots.js`) which hardcodes `stateful=false` regardless of request body.
- Snapshot name validation uses the EXISTING `isValidSnapshotName` from `lib/snapshot.js` — do not write a new validator.
- Auto-generated snapshot names use the format `snapshot-YYYYMMDD-HHMMSS` (UTC), mirroring `lib/backup.js`'s `backupName()` exactly in approach (see `lib/backup.js:6-10` for the exact pattern to follow).
- A write directive is NEVER executed automatically — it always produces a `pendingAction` ticket requiring explicit `POST /api/assistant/actions/:id/approve` (operator role + session ownership, both already enforced at that route and unchanged by this plan).
- `description` strings shown in the approval card are always SERVER-GENERATED from validated data, never LLM prose — matching `describeCreateAction`'s existing property.
- No new UI work — the existing action-card rendering already renders whatever `pendingAction.description` string the server sends.
- Out of scope: no `list_snapshots` read tool, no delete/restore snapshot tools, no recovery-metadata (purpose/label/milestone/notes).

---

### Task 1: `lib/snapshotName.js` — auto-generated snapshot name helper

**Files:**
- Create: `incus-control/lib/snapshotName.js`
- Test: `incus-control/test/snapshotName.test.js`

**Interfaces:**
- Produces: `snapshotName(nowEpoch = Date.now()) -> string` — a name in the form `snapshot-YYYYMMDD-HHMMSS` (UTC), used by Task 3 when Jarvis's directive omits `spec.name`.

- [ ] **Step 1: Write the failing tests**

Create `incus-control/test/snapshotName.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotName } from '../lib/snapshotName.js';
import { isValidSnapshotName } from '../lib/snapshot.js';

test('snapshotName produces a valid, timestamped, deterministic-given-input name', () => {
  const n = snapshotName(Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(n, 'snapshot-20260102-030405');
  assert.ok(isValidSnapshotName(n));
});

test('snapshotName defaults to Date.now() when called with no argument', () => {
  const before = Date.now();
  const n = snapshotName();
  const after = Date.now();
  assert.match(n, /^snapshot-\d{8}-\d{6}$/);
  // Sanity: the name's embedded timestamp falls within [before, after].
  const embedded = n.match(/^snapshot-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  const asEpoch = Date.UTC(Number(embedded[1]), Number(embedded[2]) - 1, Number(embedded[3]), Number(embedded[4]), Number(embedded[5]), Number(embedded[6]));
  assert.ok(asEpoch >= before - 1000 && asEpoch <= after + 1000);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/snapshotName.test.js`
Expected: FAIL — `Cannot find module '../lib/snapshotName.js'`

- [ ] **Step 3: Write the implementation**

Create `incus-control/lib/snapshotName.js`:

```javascript
// Auto-generated snapshot name for Jarvis's create_snapshot write tool, used
// when the directive omits spec.name. Mirrors lib/backup.js's backupName()
// exactly — same UTC-timestamp approach, different prefix.
export function snapshotName(nowEpoch = Date.now()) {
  const d = new Date(nowEpoch);
  const p = (n) => String(n).padStart(2, '0');
  return `snapshot-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/snapshotName.test.js`
Expected: PASS, 2/2

- [ ] **Step 5: Commit**

```bash
cd incus-control
git add lib/snapshotName.js test/snapshotName.test.js
git commit -m "feat(incus-control): snapshotName() — auto-generated timestamped snapshot names for Jarvis"
```

---

### Task 2: `lib/assistantDirective.js` — recognize the `create_snapshot` directive shape

**Files:**
- Modify: `incus-control/lib/assistantDirective.js:17-45` (the `validate()` function)
- Test: `incus-control/test/assistant-directive.test.js`

**Interfaces:**
- Consumes: nothing new from other tasks.
- Produces: `parseDirective(replyText)` now also returns, for a valid `create_snapshot` block: `{ directive: { type: 'write', tool: 'create_snapshot', server: string, instance: string, spec: { name?: string } }, visibleText: string }`. `spec` is always an object (never `undefined`) — `{}` when no name was given. Task 3 relies on this exact shape: `directive.instance` (string), `directive.spec.name` (string, optional).

- [ ] **Step 1: Write the failing tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `create_instance`-related tests, e.g. after the "non-string cpu or memory field is invalid" test block):

```javascript
test('a valid create_snapshot write directive with an explicit name is parsed', () => {
  const reply = 'Snapshotting now.\n```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: { name: 'before-upgrade' } });
  assert.equal(result.visibleText, 'Snapshotting now.');
});

test('a create_snapshot directive with no spec.name (or no spec at all) is valid, with an empty spec object', () => {
  const withEmptySpec = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{}}\n```';
  assert.deepEqual(parseDirective(withEmptySpec).directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
  const withNoSpec = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.deepEqual(parseDirective(withNoSpec).directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
});

test('a create_snapshot directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_snapshot","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a create_snapshot spec with a non-string name is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":42}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a create_snapshot directive with unrecognized extra spec keys strips them, keeping only name', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade","stateful":true,"bogus":"x"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { name: 'before-upgrade' });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — the 5 new tests fail (directive comes back `null` or missing the new shape) because `validate()` doesn't recognize `create_snapshot` yet.

- [ ] **Step 3: Write the implementation**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately before the final `return null;` (i.e. right after the existing `create_instance` block that ends with `return { type: 'write', tool: 'create_instance', ... };`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_snapshot') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    const spec = parsed.spec;
    if (spec !== undefined && (typeof spec !== 'object' || spec === null)) return null;
    if (spec && 'name' in spec && !isNonEmptyString(spec.name)) return null;
    const cleanSpec = {};
    if (spec && isNonEmptyString(spec.name)) cleanSpec.name = spec.name;
    return { type: 'write', tool: 'create_snapshot', server: parsed.server, instance: parsed.instance, spec: cleanSpec };
  }
```

The full `validate()` function should now read (for reference — the only change is the new block inserted before the final `return null;`):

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
  return null;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 5 new ones.

- [ ] **Step 5: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (570 + 5 new = 575).

- [ ] **Step 6: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js test/assistant-directive.test.js
git commit -m "feat(incus-control): recognize the create_snapshot directive shape in parseDirective"
```

---

### Task 3: `routes/assistant.js` — wire `create_snapshot` into the write-directive handler and the approve route

**Files:**
- Modify: `incus-control/routes/assistant.js` (imports, `JARVIS_ACTION_INSTRUCTIONS`, add `describeSnapshotAction`, the `POST /api/assistant/chat` write-directive branch, the `POST /api/assistant/actions/:id/approve` route)
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `snapshotName(nowEpoch)` from Task 1 (`lib/snapshotName.js`); `parseDirective(...)` returning the `create_snapshot` shape from Task 2 (`{type:'write', tool:'create_snapshot', server, instance, spec:{name?}}`); the existing `isValidSnapshotName` from `lib/snapshot.js`; the existing `client.createSnapshot(name, snap, stateful)` from `lib/incusClient.js`.
- Produces: pending-action tickets now always carry a `kind` field (`'create_instance'` or `'create_snapshot'`), consumed by the approve route.

- [ ] **Step 1: Write the failing tests**

Add to `incus-control/test/assistant-api.test.js`. First, a test that a `create_snapshot` directive with an explicit name produces a `pendingAction` and does not call `createSnapshot` before approval (place this near the existing `'POST /api/assistant/chat proposes a create_instance write directive as a pendingAction instead of executing it'` test, e.g. immediately after it):

```javascript
test('POST /api/assistant/chat proposes a create_snapshot write directive (explicit name) as a pendingAction instead of executing it', async () => {
  const snapshotCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can snapshot that.\n```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async (name, snap, stateful) => { snapshotCalls.push({ name, snap, stateful }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp before I upgrade it, call it before-upgrade' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can snapshot that.');
  assert.equal(res.body.pendingAction.description, 'Create snapshot "before-upgrade" of myapp on tardis-lab');
  assert.equal(snapshotCalls.length, 0);
});

test('POST /api/assistant/chat proposes a create_snapshot write directive with no name, auto-generating a timestamped one', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async () => ({ ok: true }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  assert.equal(res.status, 200);
  assert.match(res.body.pendingAction.description, /^Create snapshot "snapshot-\d{8}-\d{6}" of myapp on tardis-lab$/);
});

test('POST /api/assistant/chat treats a create_snapshot directive naming an unknown server as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"nonexistent","instance":"myapp","spec":{}}\n```';
      return 'Sorry, I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Sorry, I could not find that server.');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('unknown server')), true);
});
```

Second, approve-route dispatch tests — add these near the existing `create_instance` approve tests (after the `'POST /api/assistant/actions/:id/approve executes the exact spec Jarvis proposed...'` test):

```javascript
test('POST /api/assistant/actions/:id/approve dispatches a create_snapshot ticket to client.createSnapshot with (instance, name, false)', async () => {
  const snapshotCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async (name, snap, stateful) => { snapshotCalls.push({ name, snap, stateful }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(snapshotCalls.length, 1);
  assert.deepEqual(snapshotCalls[0], { name: 'myapp', snap: 'before-upgrade', stateful: false });
});

test('POST /api/assistant/actions/:id/approve still dispatches a create_instance ticket to client.createInstance exactly as before (regression check for the kind-based dispatch)', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'myapp');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — the 5 new tests fail. The `create_snapshot` chat tests fail because `directive.type === 'write'` currently always treats the directive as `create_instance` (calls `isValidInstanceName(directive.spec.name)` on a snapshot directive that has no such field, then `buildCreateSpec`, producing a wrong/broken description or a thrown error). The approve-dispatch tests fail because the approve route always calls `client.createInstance(data.spec)` regardless of ticket kind.

- [ ] **Step 3: Write the implementation**

In `incus-control/routes/assistant.js`, add two imports after the existing `import { isValidInstanceName } from '../lib/validate.js';` line:

```javascript
import { isValidSnapshotName } from '../lib/snapshot.js';
import { snapshotName } from '../lib/snapshotName.js';
```

Add a new `describeSnapshotAction` function immediately after the existing `describeCreateAction` function (which currently ends at the line `return \`Create ${kind} "${spec.name}" on ${serverName} using ${image}${profilesNote}\`;\n}`):

```javascript
function describeSnapshotAction(instanceName, snapName, serverName) {
  return `Create snapshot "${snapName}" of ${instanceName} on ${serverName}`;
}
```

Update `JARVIS_ACTION_INSTRUCTIONS` (the long single-line string) to describe the new directive shape. Replace the existing string entirely with this (only change: the new sentence describing `create_snapshot`, inserted right after the `create_instance` shape description and before the `"spec" may also include "profiles"...` sentence):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; or {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

Replace the write-directive branch inside `POST /api/assistant/chat` (currently the block starting `if (directive.type === 'write') {` through its closing `}`) with:

```javascript
      if (directive.type === 'write') {
        const servers = await getServerStore().list();
        const server = servers.find((s) => s.name === directive.server);
        if (!server) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: `unknown server "${directive.server}"` })}` }];
          continue;
        }
        if (directive.tool === 'create_snapshot') {
          const snapName = directive.spec.name || snapshotName();
          if (!isValidSnapshotName(snapName)) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: 'invalid snapshot name' })}` }];
            continue;
          }
          const description = describeSnapshotAction(directive.instance, snapName, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_snapshot', userId: req.session.userId, serverId: server.id, instance: directive.instance, snapshotName: snapName, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
        if (!isValidInstanceName(directive.spec.name)) {
          loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: 'invalid instance name' })}` }];
          continue;
        }
        const incusSpec = buildCreateSpec(directive.spec);
        const description = describeCreateAction(directive.spec, server.name);
        const id = getPendingActionTickets().issue({ kind: 'create_instance', userId: req.session.userId, serverId: server.id, spec: incusSpec, description });
        return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
      }
```

Replace the body of `POST /api/assistant/actions/:id/approve` (currently ending with `await client.createInstance(data.spec); res.status(201).json({ ok: true, name: data.spec.name });`) with:

```javascript
  router.post('/api/assistant/actions/:id/approve', requireRole('operator'), asyncHandler(async (req, res) => {
    // Check ownership before consuming — a non-owner's failed attempt must never
    // burn the proposal for the actual owner (defense-in-depth; the id is a
    // random secret only the proposing session ever sees, but this costs nothing).
    const peeked = getPendingActionTickets().peek(req.params.id);
    if (!peeked) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    if (peeked.userId !== req.session.userId) return res.status(403).json({ error: 'forbidden' });
    const data = getPendingActionTickets().consume(req.params.id);
    if (!data) return res.status(404).json({ error: 'this proposal has expired or was already resolved' });
    const server = await getServerStore().get(data.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const client = await clientFactory(server);
    if (data.kind === 'create_snapshot') {
      await client.createSnapshot(data.instance, data.snapshotName, false);
      return res.status(201).json({ ok: true, name: data.snapshotName, instance: data.instance });
    }
    await client.createInstance(data.spec);
    res.status(201).json({ ok: true, name: data.spec.name });
  }));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: PASS, all tests including the 5 new ones.

- [ ] **Step 5: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (575 + 5 new = 580).

- [ ] **Step 6: Commit**

```bash
cd incus-control
git add routes/assistant.js test/assistant-api.test.js
git commit -m "feat(incus-control): create_snapshot write tool — Jarvis can now propose stateless snapshots, approved via the same ticket flow as create_instance"
```

---

### Task 4: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (580 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. This build has no new system dependencies (no Dockerfile change needed) — it should take the same time as any ordinary JS-only release, not the longer Piper-style build.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the REAL configured Anthropic provider (or whichever provider is configured), against a real instance on the real cluster:
1. Ask Jarvis (via `POST /api/assistant/chat`) to snapshot a real, currently-existing instance without specifying a name. Confirm the response includes a `pendingAction` whose `description` contains a `snapshot-YYYYMMDD-HHMMSS`-shaped name.
2. Approve it via `POST /api/assistant/actions/:id/approve`. Confirm `201` and the response body's `name`/`instance` match what was proposed.
3. Confirm the snapshot actually exists via the existing direct route: `GET /api/servers/:serverId/instances/:name/snapshots` should list the new snapshot name.
4. Delete the test snapshot via the existing direct route (`DELETE /api/servers/:serverId/instances/:name/snapshots/:snap`) to leave the instance as it was found.
5. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `create_snapshot` write tool shipped on `:vNN` — a second write tool alongside `create_instance`, same approve/reject ticket flow, always stateless, auto-generates a `snapshot-YYYYMMDD-HHMMSS` name when the human doesn't specify one. Note the `kind` field added to pending-action tickets so the one shared ticket store now dispatches two write kinds in the approve route.
