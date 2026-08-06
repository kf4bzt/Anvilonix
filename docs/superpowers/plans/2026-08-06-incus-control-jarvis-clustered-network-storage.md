# Cluster-Aware Jarvis create_network/create_storage_pool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix `create_network`/`create_storage_pool` so they work on real multi-node Incus clusters, by having Jarvis auto-detect clustering and resolve a `perMember` array at proposal time, reusing the direct UI's already-working clustered creation path.

**Architecture:** `createNetworkWithRollback`/`createStoragePoolWithRollback` gain a fourth `perMember` parameter (passed straight to the existing `buildNetworkCluster`/`buildClusterCreate`); `routes/resourceMgmt.js`'s duplicated inline clustered-branch code collapses into a single call to the shared function; `routes/assistant.js`'s write-directive handler resolves the real cluster member list via `client.getCluster()`/`listClusterMembers()` before validating and issuing a ticket, storing the resolved `perMember` in the ticket for a pure replay at approval time.

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Non-clustered servers are completely unaffected — `perMember` stays `[]`, the existing already-working single-step path, byte-identical output to today.
- Proposal-time resolution of the cluster member list is the FIRST case of a write directive's validation making a real Incus call — a deliberate, documented exception.
- The fully-resolved `perMember` array (not the raw `directive.spec.perMember` map) is stored in the ticket at proposal time — approval time is a pure replay, no re-resolution.
- `directive.spec.perMember` is optional; when a driver/type has no per-member schema fields (`bridge`, `ovn`, `ceph`), Jarvis needs to supply nothing and the fix is fully automatic.
- `routes/resourceMgmt.js`'s existing tests (`test/network-api.test.js`, `test/storage-pool-api.test.js`) must pass completely unmodified after its simplification — proof of a pure refactor.
- `client.getCluster()`/`client.listClusterMembers()` failures at proposal time degrade to treating the server as non-clustered (`perMember: []`) — a safe failure mode, never a route crash.

---

### Task 1: Extend `createNetworkWithRollback`/`createStoragePoolWithRollback` with a `perMember` parameter, simplify the direct routes

**Files:**
- Modify: `incus-control/lib/createNetworkAction.js`
- Modify: `incus-control/lib/createStoragePoolAction.js`
- Modify: `incus-control/routes/resourceMgmt.js`
- Test: `incus-control/test/createNetworkAction.test.js`
- Test: `incus-control/test/createStoragePoolAction.test.js`

**Interfaces:**
- Produces: `createNetworkWithRollback(client, type, name, sharedValues, perMember = []) -> Promise<void>` and `createStoragePoolWithRollback(client, driver, name, sharedValues, perMember = []) -> Promise<void>` — both now pass `perMember` straight through to `buildNetworkCluster`/`buildClusterCreate` instead of hardcoding `[]`. This is what Task 3's proposal-time resolution and approve dispatch will call with a real, non-empty `perMember` on clustered targets.

- [ ] **Step 1: Write the failing tests**

Add to `incus-control/test/createNetworkAction.test.js` (append after the existing 2 tests):

```javascript
test('createNetworkWithRollback issues per-member pending calls then a final call when perMember is supplied', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  const perMember = [{ target: 'node1', values: { parent: 'eth0' } }, { target: 'node2', values: { parent: 'eth1' } }];
  await createNetworkWithRollback(client, 'macvlan', 'mv0', {}, perMember);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['node1', 'node2', null]);
  assert.equal(creates[0][2].config.parent, 'eth0');
  assert.equal(creates[1][2].config.parent, 'eth1');
});

test('createNetworkWithRollback with an empty perMember array behaves exactly as before (single call, no target)', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await createNetworkWithRollback(client, 'bridge', 'br-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'br-jarvis', type: 'bridge', config: {}, description: 'test' }]);
});
```

Add to `incus-control/test/createStoragePoolAction.test.js` (append after the existing 2 tests):

```javascript
test('createStoragePoolWithRollback issues per-member pending calls then a final call when perMember is supplied', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  const perMember = [{ target: 'node1', values: { source: '/dev/sdb' } }, { target: 'node2', values: { source: '/dev/sdc' } }];
  await createStoragePoolWithRollback(client, 'btrfs', 'p', {}, perMember);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['node1', 'node2', null]);
  assert.equal(creates[0][2].config.source, '/dev/sdb');
  assert.equal(creates[1][2].config.source, '/dev/sdc');
});

test('createStoragePoolWithRollback with an empty perMember array behaves exactly as before (single call, no target)', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'pool-jarvis', driver: 'dir', config: {}, description: 'test' }]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/createNetworkAction.test.js test/createStoragePoolAction.test.js`
Expected: FAIL — the 2 new per-member tests fail (both functions currently ignore any fourth argument and always call `buildNetworkCluster`/`buildClusterCreate` with a hardcoded `[]`).

- [ ] **Step 3: Update the implementations**

Replace the full content of `incus-control/lib/createNetworkAction.js` with:

```javascript
// Shared by the direct UI's network-create route and Jarvis's create_network
// write tool, so both produce identical behavior. Extracted verbatim from
// what was previously inline in routes/resourceMgmt.js.
import { buildNetworkCluster } from './networkForm.js';

export async function createNetworkWithRollback(client, type, name, sharedValues, perMember = []) {
  const plan = buildNetworkCluster(type, name, sharedValues, perMember);
  try {
    for (const step of plan) await client.createNetwork(step.body, step.target);
  } catch (err) {
    await client.deleteNetwork(name).catch(() => {}); // best-effort rollback of the pending network
    throw err;
  }
}
```

Replace the full content of `incus-control/lib/createStoragePoolAction.js` with:

```javascript
// Shared by the direct UI's storage-pool-create route and Jarvis's
// create_storage_pool write tool, so both produce identical behavior.
// Extracted verbatim from what was previously inline in routes/resourceMgmt.js.
import { buildClusterCreate } from './storagePoolForm.js';

export async function createStoragePoolWithRollback(client, driver, name, sharedValues, perMember = []) {
  const plan = buildClusterCreate(driver, name, sharedValues, perMember);
  try {
    for (const step of plan) await client.createStoragePool(step.body, step.target);
  } catch (err) {
    await client.deleteStoragePool(name).catch(() => {}); // best-effort rollback of the pending pool
    throw err;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd incus-control && node --test test/createNetworkAction.test.js test/createStoragePoolAction.test.js`
Expected: PASS, 4/4 each (8 total).

- [ ] **Step 5: Simplify `routes/resourceMgmt.js`'s two `POST` routes**

Replace the `POST /api/servers/:serverId/networks` route body with:

```javascript
  router.post('/api/servers/:serverId/networks', admin, asyncHandler(async (req, res) => {
    const { type, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const v = validateNetworkForm(type, { name, ...values }, Array.isArray(perMember) ? perMember : []);
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    await createNetworkWithRollback(c, type, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    res.status(201).json({ ok: true, name });
  }));
```

Replace the `POST /api/servers/:serverId/storage-pools` route body with:

```javascript
  router.post('/api/servers/:serverId/storage-pools', admin, asyncHandler(async (req, res) => {
    const { driver, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const v = validatePoolForm(driver, { name, ...values });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    await createStoragePoolWithRollback(c, driver, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    res.status(201).json({ ok: true, name });
  }));
```

(`buildNetworkCluster`/`buildClusterCreate` remain imported and used by the `PUT` edit routes further down in the same file — do not remove those imports. Only the two `POST` routes' bodies change.)

- [ ] **Step 6: Run the existing direct-route tests to confirm the simplification is a pure regression**

Run: `cd incus-control && node --test test/network-api.test.js test/storage-pool-api.test.js`
Expected: PASS — all 10 existing tests (5 + 5) pass completely unmodified, including the clustered-create and rollback-on-failure tests.

- [ ] **Step 7: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (663 + 4 new = 667).

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add lib/createNetworkAction.js lib/createStoragePoolAction.js routes/resourceMgmt.js test/createNetworkAction.test.js test/createStoragePoolAction.test.js
git commit -m "refactor(incus-control): thread perMember through createNetworkWithRollback/createStoragePoolWithRollback, simplify the direct routes to always use the shared functions"
```

---

### Task 2: `spec.perMember` directive validation

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Test: `incus-control/test/assistant-directive.test.js`

**Interfaces:**
- Produces: `create_network`/`create_storage_pool` directives now carry an additional `spec.perMember` field (a plain object, default `{}`) — `{"type":"write","tool":"create_network","server":"...","spec":{"type":"...","name":"...","description":"...","values":{},"perMember":{"node1":{"parent":"eth0"}}}}`. This is what Task 3's proposal-time resolution reads to fill in real per-member values for drivers/types that need them.

- [ ] **Step 1: Write the failing tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `create_profile`-related tests):

```javascript
test('a create_network directive with a valid spec.perMember map is parsed, preserved as-is', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","values":{},"perMember":{"node1":{"parent":"eth0"},"node2":{"parent":"eth1"}}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, { node1: { parent: 'eth0' }, node2: { parent: 'eth1' } });
});

test('a create_network directive with no spec.perMember defaults to {}', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, {});
});

test('a create_network directive with a malformed spec.perMember is invalid', () => {
  const notObject = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0","perMember":"node1"}}\n```';
  assert.equal(parseDirective(notObject).directive, null);
  const memberValueNotObject = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0","perMember":{"node1":"eth0"}}}\n```';
  assert.equal(parseDirective(memberValueNotObject).directive, null);
});

test('a create_storage_pool directive with a valid spec.perMember map is parsed, preserved as-is', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"btrfs","name":"p","values":{},"perMember":{"node1":{"source":"/dev/sdb"}}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, { node1: { source: '/dev/sdb' } });
});

test('a create_storage_pool directive with no spec.perMember defaults to {}', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"p"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, {});
});

test('a create_storage_pool directive with a malformed spec.perMember is invalid', () => {
  const notObject = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"p","perMember":["a"]}}\n```';
  assert.equal(parseDirective(notObject).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 6 new tests fail because `validate()` doesn't recognize or default `spec.perMember` yet.

- [ ] **Step 3: Implement the validation change**

In `incus-control/lib/assistantDirective.js`, add a small helper function immediately after the existing `isStringArray` function:

```javascript
function isPerMemberMap(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.values(v).every((mv) => typeof mv === 'object' && mv !== null && !Array.isArray(mv));
}
```

Replace the `create_network` branch entirely with:

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_network') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!NETWORK_TYPES.includes(spec.type)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { type: 'write', tool: 'create_network', server: parsed.server, spec: { type: spec.type, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
```

Replace the `create_storage_pool` branch entirely with:

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_storage_pool') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!POOL_DRIVERS.includes(spec.driver)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    if ('perMember' in spec && !isPerMemberMap(spec.perMember)) return null;
    return { type: 'write', tool: 'create_storage_pool', server: parsed.server, spec: { driver: spec.driver, name: spec.name, description: spec.description || '', values: spec.values || {}, perMember: spec.perMember || {} } };
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 6 new ones.

- [ ] **Step 5: Fix 4 existing tests in `assistant-directive.test.js` broken by the new `spec.perMember` default field**

Adding `perMember: {}` to the returned `spec` object breaks 4 pre-existing `deepEqual` assertions in `incus-control/test/assistant-directive.test.js` that don't yet expect it:

In the test named `'a valid create_network write directive is parsed'`, change:
```javascript
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_network', server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {} } });
```
to:
```javascript
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_network', server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} } });
```

In the test named `'a create_network directive defaults description to empty string and values to {} when omitted'`, change:
```javascript
  assert.deepEqual(result.directive.spec, { type: 'bridge', name: 'br-jarvis', description: '', values: {} });
```
to:
```javascript
  assert.deepEqual(result.directive.spec, { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} });
```

In the test named `'a valid create_storage_pool write directive is parsed'`, change:
```javascript
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_storage_pool', server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {} } });
```
to:
```javascript
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_storage_pool', server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} } });
```

In the test named `'a create_storage_pool directive defaults description to empty string and values to {} when omitted'`, change:
```javascript
  assert.deepEqual(result.directive.spec, { driver: 'dir', name: 'pool-jarvis', description: '', values: {} });
```
to:
```javascript
  assert.deepEqual(result.directive.spec, { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} });
```

(The `create_snapshot` and `create_profile` directive tests' own `deepEqual` assertions are unaffected — `perMember` is only added to `create_network`/`create_storage_pool` specs.)

- [ ] **Step 6: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (667 + 6 new = 673).

- [ ] **Step 7: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js test/assistant-directive.test.js
git commit -m "feat(incus-control): create_network/create_storage_pool directives gain an optional spec.perMember field"
```

---

### Task 3: Cluster-aware resolution in `routes/assistant.js` — proposal time, approve dispatch, and the system prompt

**Files:**
- Modify: `incus-control/routes/assistant.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `client.getCluster()`, `client.listClusterMembers()` (`lib/incusClient.js`, already exist — same methods `list_cluster_members` already uses); the updated `createNetworkWithRollback`/`createStoragePoolWithRollback(client, type/driver, name, sharedValues, perMember)` from Task 1; `directive.spec.perMember` from Task 2.
- Produces: pending-action tickets for `create_network`/`create_storage_pool` now carry an additional `perMember` field (the fully-resolved array, e.g. `[{target:'node1',values:{...}},{target:'node2',values:{...}},{target:null,values:{...}}]` or `[]` for non-clustered) alongside the existing `spec`.

- [ ] **Step 1: Write the failing chat-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `create_network`-related tests):

```javascript
test('POST /api/assistant/chat resolves a real perMember array from the cluster member list before issuing a create_network ticket (clustered server)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async () => ({}),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  assert.equal(res.status, 200);
  assert.ok(res.body.pendingAction, 'expected a pendingAction to be proposed, not a validation failure');
});

test('POST /api/assistant/chat leaves perMember empty for a non-clustered server (regression: single-server path unchanged)', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: false }),
    createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
});

test('POST /api/assistant/chat treats an incomplete spec.perMember for a network type needing per-member fields as a tool error, not a route failure (clustered server) — macvlan\'s "parent" field is the only currently-schema\'d required-per-member field in this codebase (no pool driver has one), so this uses create_network, not create_storage_pool', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","perMember":{"node1":{"parent":"eth0"}}}}\n```';
      return 'I need a parent interface for node2 as well — which one should I use there?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async () => { throw new Error('must not be called'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0, parent eth0 on node1' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I need a parent interface for node2 as well — which one should I use there?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('every member')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_network ticket with a resolved clustered perMember, producing per-member-then-final calls', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","perMember":{"node1":{"parent":"eth0"},"node2":{"parent":"eth1"}}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0, parent eth0 on node1 and eth1 on node2' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 3);
  assert.deepEqual(createCalls.map((c) => c.target), ['node1', 'node2', null]);
  assert.equal(createCalls[0].body.config.parent, 'eth0');
  assert.equal(createCalls[1].body.config.parent, 'eth1');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 4 new tests fail (the write-directive handler doesn't yet resolve cluster membership, and `validateNetworkForm`/`validatePoolForm` are still called with a hardcoded `[]`).

- [ ] **Step 3: Implement proposal-time cluster resolution for `create_network`**

In `incus-control/routes/assistant.js`, replace the `create_network` branch inside `POST /api/assistant/chat`'s write-directive handling with:

```javascript
        if (directive.tool === 'create_network') {
          const client = await clientFactory(server);
          const cluster = await client.getCluster().catch(() => ({ enabled: false }));
          let perMember = [];
          if (cluster && cluster.enabled) {
            const raw = await client.listClusterMembers().catch(() => []);
            const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
            perMember = memberNames.map((name) => ({ target: name, values: (directive.spec.perMember && directive.spec.perMember[name]) || {} }));
          }
          const v = validateNetworkForm(directive.spec.type, { name: directive.spec.name, ...directive.spec.values }, perMember);
          if (!v.ok) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
            continue;
          }
          const description = describeCreateNetworkAction(directive.spec.type, directive.spec.name, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_network', userId: req.session.userId, serverId: server.id, spec: directive.spec, perMember, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

- [ ] **Step 4: Implement proposal-time cluster resolution for `create_storage_pool`**

Replace the `create_storage_pool` branch with:

```javascript
        if (directive.tool === 'create_storage_pool') {
          const client = await clientFactory(server);
          const cluster = await client.getCluster().catch(() => ({ enabled: false }));
          let perMember = [];
          if (cluster && cluster.enabled) {
            const raw = await client.listClusterMembers().catch(() => []);
            const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
            perMember = memberNames.map((name) => ({ target: name, values: (directive.spec.perMember && directive.spec.perMember[name]) || {} }));
          }
          const v = validatePoolForm(directive.spec.driver, { name: directive.spec.name, ...directive.spec.values });
          if (!v.ok) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
            continue;
          }
          const description = describeCreateStoragePoolAction(directive.spec.driver, directive.spec.name, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_storage_pool', userId: req.session.userId, serverId: server.id, spec: directive.spec, perMember, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

Note: `validatePoolForm(driver, values)` genuinely takes only two parameters (confirmed against `lib/storagePoolForm.js`) — unlike `validateNetworkForm`, it has no `perMember` parameter and no per-member-completeness check at all (a real, pre-existing asymmetry between the two form libraries; no current pool driver schema marks a per-member field `required`, so this asymmetry has no observable effect today). Call it exactly as it already is, with only two arguments — do NOT attempt to pass `perMember` to it.

- [ ] **Step 5: Implement the approve-dispatch changes**

Replace the `create_network` branch inside `POST /api/assistant/actions/:id/approve` with:

```javascript
    if (data.kind === 'create_network') {
      await createNetworkWithRollback(client, data.spec.type, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
```

Replace the `create_storage_pool` branch with:

```javascript
    if (data.kind === 'create_storage_pool') {
      await createStoragePoolWithRollback(client, data.spec.driver, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
```

- [ ] **Step 6: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS`'s `create_network` and `create_storage_pool` clauses to mention `spec.perMember`. Replace the existing string entirely with this (only change: the `create_network` and `create_storage_pool` clauses each gain a `perMember` mention):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"create_network","server":"<server name>","spec":{"type":"bridge"|"ovn"|"macvlan"|"physical","name":"<name>","description":"<optional>","values":{},"perMember":{}}} to PROPOSE creating a network — "type" MUST be one of exactly those four values, "values" holds type-specific fields (fill in ONLY fields the human specified or that are clearly implied — never invent a placeholder value for a field you don\'t actually know); on a CLUSTERED server, some types (macvlan, physical) need a real value per cluster member (e.g. a different parent interface on each node) — supply it via "perMember", an object keyed by the EXACT member name (from a prior list_cluster_members read) mapping to that member\'s field values, e.g. {"node1":{"parent":"eth0"}}; ask the human for real per-node values rather than inventing them, and omit "perMember" entirely for types with no per-member fields (bridge, ovn) — it is filled in automatically in that case; {"type":"write","tool":"create_storage_pool","server":"<server name>","spec":{"driver":"dir"|"btrfs"|"zfs"|"lvm"|"ceph","name":"<name>","description":"<optional>","values":{},"perMember":{}}} to PROPOSE creating a storage pool — "driver" MUST be one of exactly those five values, "values" holds driver-specific fields (same "never invent a placeholder" rule as create_network); same "perMember" rule as create_network — dir/btrfs/zfs/lvm often need a real per-node device path, ceph does not; {"type":"write","tool":"create_profile","server":"<server name>","spec":{"name":"<name>","description":"<optional>","cpu":"<optional core count>","memory":"<optional, e.g. 2GB>","config":{},"devices":[]}} to PROPOSE creating a profile — OMIT "cpu"/"memory"/"config"/"devices" entirely rather than filling them with placeholder values when you don\'t have real ones; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 7: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones from this task.

- [ ] **Step 8: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (673 + 4 new = 677).

- [ ] **Step 9: Commit**

```bash
cd incus-control
git add routes/assistant.js test/assistant-api.test.js
git commit -m "fix(incus-control): create_network/create_storage_pool now auto-detect clustering and resolve a real perMember array at proposal time, fixing them on multi-node Incus clusters"
```

---

### Task 4: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (677 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against the REAL multi-node "Incus Cluster" server that failed in the prior live verification:
1. Ask Jarvis to create a `bridge` network with a short (≤15 char), throwaway name and no `perMember`. Approve it. Confirm via `GET /api/servers/:serverId/networks/:name` that it now genuinely succeeds (this previously failed with "not pending on any node" — confirm that error no longer occurs). Delete it via the direct DELETE route afterward.
2. Ask Jarvis to create a `dir` storage pool with a throwaway name and no `perMember`. Approve it. Confirm it exists via the direct GET route. Delete it via the direct DELETE route afterward.
3. If practical, ask Jarvis to create a network/pool that DOES need per-member values (e.g. `macvlan` with a real parent interface, or `btrfs` with a real device path) supplying `perMember` explicitly, to confirm the full per-member-value path also works end to end — skip this sub-step if no safe real device/interface is available to test against on this cluster, and note the skip.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: `create_network`/`create_storage_pool` are now cluster-aware, shipped on `:vNN` — fixes the real multi-node-cluster failure found live-verifying `:v88`. Note the root cause (Incus requires a per-member "pending" registration step for these two resource types on clustered deployments, regardless of whether the driver/type has per-member config fields) and that the fix mirrors the direct UI's own already-working client-side auto-detection, now done server-side for Jarvis at proposal time.
