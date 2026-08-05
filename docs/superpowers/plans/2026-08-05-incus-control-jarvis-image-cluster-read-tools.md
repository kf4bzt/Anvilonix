# Jarvis `list_images` / `search_remote_images` / `list_cluster_members` Read Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add three more read tools Jarvis can use (no approval needed, execute immediately): `list_images` (local cached images), `search_remote_images` (the searchable remote catalog, keyword-required), `list_cluster_members` (per-server cluster membership).

**Architecture:** Three new directive shapes validated in `lib/assistantDirective.js`; three new branches in `routes/assistant.js`'s `executeReadTool`, reusing existing client methods/normalizers already used by the direct UI routes (`routes/images.js`, `routes/cluster.js`). `search_remote_images` requires threading `fetchRemoteImages` into `assistantRoutes(...)` (already flows through `createApp`/`makeApp`, just not yet passed to this router).

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- All three are read tools — execute immediately, no approval, no `pendingAction` ticket.
- No separate server-status read tool — that data is already in every fleet snapshot.
- `search_remote_images` REQUIRES a non-empty `query` — the directive is invalid without one. Matching is substring, case-insensitive, against `alias`/`os`/`release`.
- Raw byte fields (`list_images`' `size`, `list_cluster_members`' `memoryTotal`/`memoryUsed`) are reformatted via the EXISTING `lib/formatUsage.js`'s `formatBytes` before reaching Jarvis — never raw bytes.
- `list_cluster_members` on a non-clustered server returns `{enabled: false}`, not an error.
- All three sit inside `executeReadTool`'s existing try/catch — no new error-handling code, failures fall through the existing `{error: e.expose ? e.message : 'unable to reach that server'}` path.
- No new UI work.

---

### Task 1: `list_images` — local cached/uploaded images

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, `executeReadTool`)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.listImages()` (`lib/incusClient.js`) and `normalizeLocalImage(img)` (`lib/imageNormalize.js`, returns `{alias, os, release, arch, type, fingerprint, description, size, cached, lastUsedAt, uploadedAt}`); the existing `formatBytes(n)` (`lib/formatUsage.js`).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'read', tool: 'list_images', server: string }, visibleText }`. `executeReadTool` handles `directive.tool === 'list_images'`, returning an array of normalized images with `size` replaced by its `formatBytes` string.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `delete_instance`-related tests):

```javascript
test('a valid list_images read directive is parsed', () => {
  const reply = 'Checking images.\n```jarvis-action\n{"type":"read","tool":"list_images","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_images', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking images.');
});

test('a list_images directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_images"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — both new tests fail because `validate()` doesn't recognize `list_images` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the existing `list_snapshots` branch (i.e. right after its closing `}` and before the `create_instance` branch):

```javascript
  if (parsed.type === 'read' && parsed.tool === 'list_images') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_images', server: parsed.server };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 2 new ones.

- [ ] **Step 5: Write the failing chat-route test**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `list_snapshots`-related chat test):

```javascript
test('POST /api/assistant/chat executes a list_images read directive, formatting size in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_images","server":"tardis-lab"}\n```';
      return 'tardis-lab has one cached image: debian 12.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listImages: async () => [{ aliases: [{ name: 'debian12' }], properties: { os: 'Debian', release: '12', description: 'Debian 12' }, architecture: 'x86_64', type: 'container', fingerprint: 'abc123', size: 536870912, cached: true, last_used_at: '', uploaded_at: '2026-08-01T00:00:00Z' }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what images are cached on tardis-lab?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'tardis-lab has one cached image: debian 12.');
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"size":"512\.0 MiB"/);
  assert.doesNotMatch(toolResultMessage.content, /536870912/);
});
```

- [ ] **Step 6: Run the chat-route test to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `executeReadTool` doesn't recognize `list_images` yet, so the fake `listImages` is never called and no matching `[Tool result]` message is produced (or the directive is silently treated as `list_instances`, calling `listInstances` which the fake doesn't provide).

- [ ] **Step 7: Implement the `executeReadTool` branch**

In `incus-control/routes/assistant.js`, add a new import after the existing `import { isValidSnapshotName, normalizeSnapshot } from '../lib/snapshot.js';` line:

```javascript
import { normalizeLocalImage } from '../lib/imageNormalize.js';
```

Add a new branch inside `executeReadTool`'s `try` block, immediately after the existing `if (directive.tool === 'list_snapshots') { ... }` block (i.e. after its closing `}`, before the `// listInstances() uses recursion=2` comment):

```javascript
    if (directive.tool === 'list_images') {
      const images = await client.listImages();
      return (Array.isArray(images) ? images : []).map((img) => {
        const normalized = normalizeLocalImage(img);
        return { ...normalized, size: formatBytes(normalized.size) };
      });
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new read tool. Replace the existing string entirely with this (only change: `list_images` inserted right after `list_snapshots`'s description and before `create_instance`'s description):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 3 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (615 + 3 new = 618).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): list_images read tool — Jarvis can now see images already cached/uploaded on a server"
```

---

### Task 2: `search_remote_images` — the searchable remote catalog, keyword-required

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`assistantRoutes(...)` signature, `executeReadTool`, `JARVIS_ACTION_INSTRUCTIONS`)
- Modify: `incus-control/server.js` (thread `resolvedFetchRemoteImages` into the `assistantRoutes(...)` call)
- Modify: `incus-control/test/_agent.js` (thread `fetchRemoteImages` into `makeApp`'s call to `executeReadTool`'s dependencies — already flows through `createApp`, just confirm it reaches `assistantRoutes`)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.serverInfo()` (returns `{environment: {architectures: [...]}}`), `incusArchToSimplestreams(arch)` (`lib/archMap.js`), and `fetchRemoteImages({imageServer, arch})` (`lib/simplestreams.js`, returns an array of `{alias, os, release, releaseRaw, serial, variant, container, vm}`) — the SAME three pieces `routes/images.js`'s `GET .../images/remote` already composes.
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'read', tool: 'search_remote_images', server: string, query: string }, visibleText }`. `executeReadTool` handles `directive.tool === 'search_remote_images'`, filtering the catalog by case-insensitive substring match of `query` against `alias`/`os`/`release`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `list_images`-related tests from Task 1):

```javascript
test('a valid search_remote_images read directive is parsed', () => {
  const reply = 'Searching now.\n```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":"ubuntu"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'search_remote_images', server: 'tardis-lab', query: 'ubuntu' });
  assert.equal(result.visibleText, 'Searching now.');
});

test('a search_remote_images directive missing server or query is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"read","tool":"search_remote_images","query":"ubuntu"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noQuery = '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noQuery).directive, null);
  const emptyQuery = '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":""}\n```';
  assert.equal(parseDirective(emptyQuery).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 3 new tests fail because `validate()` doesn't recognize `search_remote_images` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the `list_images` branch added in Task 1 (i.e. right after its closing `}` and before the `create_instance` branch):

```javascript
  if (parsed.type === 'read' && parsed.tool === 'search_remote_images') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.query)) return null;
    return { type: 'read', tool: 'search_remote_images', server: parsed.server, query: parsed.query };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 3 new ones.

- [ ] **Step 5: Write the failing chat-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the `list_images` test from Task 1):

```javascript
test('POST /api/assistant/chat executes a search_remote_images read directive, filtering by query (case-insensitive substring match on alias/os/release)', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":"UBUNTU"}\n```';
      return 'There are Ubuntu Noble and Ubuntu Jammy images available.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ serverInfo: async () => ({ environment: { architectures: ['x86_64'] } }) });
  const fetchRemoteImages = async ({ imageServer, arch }) => {
    assert.equal(arch, 'amd64');
    return [
      { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'Noble', releaseRaw: 'noble', serial: '1', variant: 'default', container: true, vm: false },
      { alias: 'ubuntu/jammy', os: 'Ubuntu', release: 'Jammy', releaseRaw: 'jammy', serial: '1', variant: 'default', container: true, vm: false },
      { alias: 'debian/12', os: 'Debian', release: '12', releaseRaw: '12', serial: '1', variant: 'default', container: true, vm: false },
    ];
  };
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, fetchRemoteImages });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what ubuntu images are available on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /ubuntu\/noble/);
  assert.match(toolResultMessage.content, /ubuntu\/jammy/);
  assert.doesNotMatch(toolResultMessage.content, /debian/);
});
```

- [ ] **Step 6: Run the chat-route test to verify it fails**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `executeReadTool` doesn't recognize `search_remote_images` yet, and `assistantRoutes` doesn't receive `fetchRemoteImages` at all yet, so there's no way to call it.

- [ ] **Step 7: Thread `fetchRemoteImages` into `assistantRoutes`**

In `incus-control/routes/assistant.js`, update the `assistantRoutes(...)` function signature (currently `export function assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, synthesizeSpeech }) {`) to add `fetchRemoteImages`:

```javascript
export function assistantRoutes({ resolveAssistant, buildSnapshot, getServerStore, clientFactory, getPendingActionTickets, synthesizeSpeech, fetchRemoteImages }) {
```

Update `executeReadTool`'s destructured parameter (currently `async function executeReadTool(directive, { getServerStore, clientFactory }) {`) to also accept `fetchRemoteImages`:

```javascript
async function executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages }) {
```

Update the ONE call site of `executeReadTool` inside `POST /api/assistant/chat` (currently `const toolResult = await executeReadTool(directive, { getServerStore, clientFactory });`) to pass it through:

```javascript
      const toolResult = await executeReadTool(directive, { getServerStore, clientFactory, fetchRemoteImages });
```

- [ ] **Step 8: Implement the `executeReadTool` branch**

In `incus-control/routes/assistant.js`, add a new import after the existing `import { normalizeLocalImage } from '../lib/imageNormalize.js';` line (added in Task 1):

```javascript
import { incusArchToSimplestreams } from '../lib/archMap.js';
```

Add a new branch inside `executeReadTool`'s `try` block, immediately after the `list_images` branch added in Task 1:

```javascript
    if (directive.tool === 'search_remote_images') {
      const info = await client.serverInfo();
      const arches = (info && info.environment && info.environment.architectures) || [];
      const arch = incusArchToSimplestreams(arches[0] || '');
      const catalog = await fetchRemoteImages({ imageServer: 'https://images.linuxcontainers.org', arch });
      const q = directive.query.toLowerCase();
      return (Array.isArray(catalog) ? catalog : []).filter((img) =>
        (img.alias || '').toLowerCase().includes(q) || (img.os || '').toLowerCase().includes(q) || (img.release || '').toLowerCase().includes(q));
    }
```

- [ ] **Step 9: Thread `fetchRemoteImages` from `server.js` into `assistantRoutes`**

In `incus-control/server.js`, find the existing `app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory, getPendingActionTickets: () => pendingActionTickets, synthesizeSpeech }));` line and add `fetchRemoteImages: resolvedFetchRemoteImages` to it:

```javascript
  app.use(assistantRoutes({ resolveAssistant: doResolveAssistant, buildSnapshot: doBuildSnapshot, getServerStore, clientFactory: resolvedClientFactory, getPendingActionTickets: () => pendingActionTickets, synthesizeSpeech, fetchRemoteImages: resolvedFetchRemoteImages }));
```

(`resolvedFetchRemoteImages` already exists earlier in this same function — `const resolvedFetchRemoteImages = fetchRemoteImages || createRemoteImages();` — this step only adds it to the `assistantRoutes` call, nothing else changes.)

- [ ] **Step 10: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new read tool. Replace the existing string entirely with this (only change: `search_remote_images` inserted right after `list_images`'s description and before `create_instance`'s description, with explicit query-required guidance):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 11: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 12: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (618 + 4 new = 622).

- [ ] **Step 13: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js server.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): search_remote_images read tool — Jarvis can now search the remote image catalog by keyword"
```

---

### Task 3: `list_cluster_members` — per-server cluster membership

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, `executeReadTool`)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.getCluster()`, `client.listClusterMembers()`, `client.getClusterMemberState(name)` (`lib/incusClient.js`), and `normalizeMember(member, state)` (`lib/clusterView.js`, returns `{name, url, status, available, roles, architecture, message, cpuThreads, memoryTotal, memoryUsed}`) — the SAME composition `routes/cluster.js`'s `GET .../cluster` already uses; the existing `formatBytes(n)`.
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'read', tool: 'list_cluster_members', server: string }, visibleText }`. `executeReadTool` handles `directive.tool === 'list_cluster_members'`, returning `{enabled: false}` for a non-clustered server, or `{enabled: true, members: [...]}` with `memoryTotal`/`memoryUsed` reformatted via `formatBytes`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `search_remote_images`-related tests from Task 2):

```javascript
test('a valid list_cluster_members read directive is parsed', () => {
  const reply = 'Checking cluster.\n```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_cluster_members', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking cluster.');
});

test('a list_cluster_members directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_cluster_members"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — both new tests fail because `validate()` doesn't recognize `list_cluster_members` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the `search_remote_images` branch added in Task 2 (i.e. right after its closing `}` and before the `create_instance` branch):

```javascript
  if (parsed.type === 'read' && parsed.tool === 'list_cluster_members') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_cluster_members', server: parsed.server };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 2 new ones.

- [ ] **Step 5: Write the failing chat-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the `search_remote_images` test from Task 2):

```javascript
test('POST /api/assistant/chat executes a list_cluster_members read directive on a non-clustered server, returning enabled:false', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
      return 'tardis-lab is not part of a cluster.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ getCluster: async () => ({ enabled: false }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'is tardis-lab clustered?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"enabled":false/);
});

test('POST /api/assistant/chat executes a list_cluster_members read directive on a clustered server, formatting member memory in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
      return 'tardis-lab has 2 cluster members.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1', status: 'Online', roles: ['database-leader'], architecture: 'x86_64' }, { server_name: 'node2', status: 'Online', roles: [], architecture: 'x86_64' }],
    getClusterMemberState: async () => ({ sysinfo: { total_ram: 17179869184, free_ram: 8589934592, cpu_threads: 8 } }),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what are the cluster members on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"node1"/);
  assert.match(toolResultMessage.content, /"memoryTotal":"16\.0 GiB"/);
  assert.match(toolResultMessage.content, /"memoryUsed":"8\.0 GiB"/);
  assert.doesNotMatch(toolResultMessage.content, /17179869184/);
});
```

- [ ] **Step 6: Run the chat-route tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — `executeReadTool` doesn't recognize `list_cluster_members` yet.

- [ ] **Step 7: Implement the `executeReadTool` branch**

In `incus-control/routes/assistant.js`, add a new import after the existing `import { incusArchToSimplestreams } from '../lib/archMap.js';` line (added in Task 2):

```javascript
import { normalizeMember } from '../lib/clusterView.js';
```

Add a new branch inside `executeReadTool`'s `try` block, immediately after the `search_remote_images` branch added in Task 2:

```javascript
    if (directive.tool === 'list_cluster_members') {
      const cluster = await client.getCluster().catch(() => ({ enabled: false }));
      if (!cluster || !cluster.enabled) return { enabled: false };
      const raw = await client.listClusterMembers().catch(() => []);
      const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
        const name = m.server_name || m.name;
        const state = await client.getClusterMemberState(name).catch(() => null);
        const normalized = normalizeMember(m, state);
        return { ...normalized, memoryTotal: formatBytes(normalized.memoryTotal), memoryUsed: formatBytes(normalized.memoryUsed) };
      }));
      return { enabled: true, members };
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new read tool. Replace the existing string entirely with this (only change: `list_cluster_members` inserted right after `search_remote_images`'s description and before `create_instance`'s description):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership (returns {"enabled":false} if the server is not part of a cluster — that is normal, not an error); {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (622 + 4 new = 626).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): list_cluster_members read tool — Jarvis can now see a server's cluster membership"
```

---

### Task 4: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (626 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against the real cluster:
1. Ask Jarvis what images are cached on the real "Incus Cluster" server. Confirm the reply names real cached images and that no raw byte count leaks through (cross-check against `GET /api/servers/:serverId/images/local`).
2. Ask Jarvis to search the remote catalog for a specific keyword (e.g. "alpine"). Confirm the reply only lists matching images, not an unrelated dump.
3. Ask Jarvis whether the real cluster has cluster members and what they are. Confirm the reply matches `GET /api/servers/:serverId/cluster`'s real data (or correctly reports non-clustered if that's the real state).
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis `list_images`/`search_remote_images`/`list_cluster_members` read tools shipped on `:vNN` — three more read tools (execute immediately, no approval), reusing the exact same client methods/normalizers the direct UI routes already use. `search_remote_images` requires a non-empty query to avoid dumping the 100+-entry remote catalog into a tool result. Note that `fetchRemoteImages` had to be threaded into `assistantRoutes(...)`'s signature and `server.js`'s wiring — the first time a dependency beyond `getServerStore`/`clientFactory` was needed by a read tool.
