# Jarvis `list_snapshots` Read Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `list_snapshots` as a third read tool Jarvis can use, executing immediately (no approval) like the existing `list_instances`/`get_instance` read tools.

**Architecture:** A fourth directive shape validated in `lib/assistantDirective.js`; a new branch in `routes/assistant.js`'s `executeReadTool` that calls the existing `client.listSnapshots(instance)` and maps results through the existing `lib/snapshot.js`'s `normalizeSnapshot`.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Executes immediately, no approval — a read tool, matching `list_instances`/`get_instance` exactly.
- Directive requires both `server` and `instance` (non-empty strings) — identical shape to the existing `get_instance` directive.
- Reuse the EXISTING `normalizeSnapshot` from `lib/snapshot.js` for the returned shape (`{name, createdAt, stateful, expiresAt}`) — do not write new formatting logic.
- No recovery-metadata (purpose/label/milestone/notes) — plain Incus snapshot data only, same exclusion `create_snapshot` already made.
- A nonexistent instance or unreachable server must surface through the EXISTING try/catch already wrapping `executeReadTool` (`{ error: e.expose ? e.message : 'unable to reach that server' }`) — no new error-handling code.
- No UI changes — read tools have no UI-visible surface beyond the chat reply text.

---

### Task 1: Wire `list_snapshots` into directive validation and `executeReadTool`

**Files:**
- Modify: `incus-control/lib/assistantDirective.js:17-55` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (imports, `JARVIS_ACTION_INSTRUCTIONS`, `executeReadTool`)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `normalizeSnapshot(s)` from `lib/snapshot.js` (returns `{name, createdAt, stateful, expiresAt}`); the existing `client.listSnapshots(name)` from `lib/incusClient.js` (returns an array of raw Incus snapshot objects, or throws on failure).
- Produces: `parseDirective(replyText)` now also returns, for a valid `list_snapshots` block: `{ directive: { type: 'read', tool: 'list_snapshots', server: string, instance: string }, visibleText: string }`. `executeReadTool` now handles `directive.tool === 'list_snapshots'`, returning an array of normalized snapshots (or an error object) as the tool result.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `create_snapshot`-related tests):

```javascript
test('a valid list_snapshots read directive is parsed', () => {
  const reply = 'Checking now.\n```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_snapshots', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Checking now.');
});

test('a list_snapshots directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"read","tool":"list_snapshots","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});
```

- [ ] **Step 2: Run the directive tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — both new tests fail because `validate()` doesn't recognize `list_snapshots` yet (returns `null` for the valid case too).

- [ ] **Step 3: Write the failing chat-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `get_instance`-related tests, e.g. after the test named `'POST /api/assistant/chat executes a get_instance read directive via listInstances...'`):

```javascript
test('POST /api/assistant/chat executes a list_snapshots read directive and folds the normalized result into the reply', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab","instance":"myapp"}\n```';
      return 'myapp has 2 snapshots: before-upgrade and nightly-1.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listSnapshots: async (name) => {
      assert.equal(name, 'myapp');
      return [
        { name: 'before-upgrade', created_at: '2026-08-01T00:00:00Z', stateful: false, expires_at: '' },
        { name: 'nightly-1', created_at: '2026-08-05T00:00:00Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' },
      ];
    },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what snapshots does myapp have?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'myapp has 2 snapshots: before-upgrade and nightly-1.');
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"before-upgrade"/);
  assert.match(toolResultMessage.content, /"name":"nightly-1"/);
  assert.match(toolResultMessage.content, /"expiresAt":null/);
});

test('POST /api/assistant/chat treats a list_snapshots directive naming an unknown server as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"nonexistent","instance":"myapp"}\n```';
      return 'Sorry, I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listSnapshots: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what snapshots does myapp have?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Sorry, I could not find that server.');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('unknown server')), true);
});
```

- [ ] **Step 4: Run the chat-route tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — the first new test fails because `executeReadTool` doesn't recognize `list_snapshots` yet (it would currently try to treat it as `list_instances`/`get_instance`, calling `client.listInstances` which the test's fake doesn't even provide, so it throws/fails). The second test may incidentally pass already (unknown-server handling is directive-agnostic) — that's fine, it still documents the required behavior for this tool.

- [ ] **Step 5: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the existing `get_instance` branch (i.e. right after the line `return { type: 'read', tool: 'get_instance', server: parsed.server, instance: parsed.instance };` and its closing `}`), and before the `create_instance` branch:

```javascript
  if (parsed.type === 'read' && parsed.tool === 'list_snapshots') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    return { type: 'read', tool: 'list_snapshots', server: parsed.server, instance: parsed.instance };
  }
```

The full `validate()` function should now read (for reference — the only change is the new block inserted after the `get_instance` branch):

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
  return null;
}
```

- [ ] **Step 6: Implement the `executeReadTool` change**

In `incus-control/routes/assistant.js`, add a new import after the existing `import { isValidSnapshotName } from '../lib/snapshot.js';` line:

```javascript
import { normalizeSnapshot } from '../lib/snapshot.js';
```

(This combines with the existing import on that line — the file should end up with a single import statement pulling both names from `'../lib/snapshot.js'`: `import { isValidSnapshotName, normalizeSnapshot } from '../lib/snapshot.js';`.)

Replace the entire `executeReadTool` function with:

```javascript
async function executeReadTool(directive, { getServerStore, clientFactory }) {
  const servers = await getServerStore().list();
  const server = servers.find((s) => s.name === directive.server);
  if (!server) return { error: `unknown server "${directive.server}"` };
  try {
    const client = await clientFactory(server);
    if (directive.tool === 'list_snapshots') {
      const snaps = await client.listSnapshots(directive.instance);
      return (Array.isArray(snaps) ? snaps : []).map(normalizeSnapshot);
    }
    // listInstances() uses recursion=2, which is what actually populates live
    // state (CPU/memory usage, IPs) — getInstance(name) alone does not, so
    // get_instance reuses the same recursive list and filters, rather than
    // silently returning zeroed-out metrics via the plain single-instance call.
    const list = await client.listInstances();
    const projected = (Array.isArray(list) ? list : []).map((i) => describeInstanceForJarvis(projectInstance(i, server.name)));
    if (directive.tool === 'list_instances') return projected;
    const match = projected.find((i) => i.name === directive.instance);
    return match || { error: `unknown instance "${directive.instance}" on "${directive.server}"` };
  } catch (e) {
    return { error: e.expose ? e.message : 'unable to reach that server' };
  }
}
```

- [ ] **Step 7: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new read tool. Replace the existing string entirely with this (only change: `list_snapshots` inserted into the shapes list, right after `get_instance` and before `create_instance`):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; or {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 8: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 9: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (582 + 4 new = 586).

- [ ] **Step 10: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): list_snapshots read tool — Jarvis can now see an instance's existing snapshots"
```

---

### Task 2: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (586 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against a real instance with at least one existing snapshot on the real cluster:
1. Ask Jarvis (via `POST /api/assistant/chat`) what snapshots a real instance has. Confirm the reply correctly names real, existing snapshots (cross-check against `GET /api/servers/:serverId/instances/:name/snapshots`, the direct route).
2. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `list_snapshots` read tool shipped on `:vNN` — a third read tool alongside `list_instances`/`get_instance`, executes immediately (no approval), reuses the existing `normalizeSnapshot`. Jarvis can now both see and (with human approval) create instance snapshots.
