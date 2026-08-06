# Jarvis Network/Storage/Profile Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Jarvis three read tools (`list_networks`, `list_storage_pools`, `list_profiles`) and four write tools (`set_instance_profiles`, `create_network`, `create_storage_pool`, `create_profile`), all reusing the exact validated code paths the direct UI already has.

**Architecture:** Two direct-UI create routes (`POST .../networks`, `POST .../storage-pools`) have their inline validate→build→create→rollback-on-failure logic extracted into shared `lib/` functions, and `routes/health.js`'s local `assemblePools` helper is extracted into a shared function — all three now called by BOTH the direct route and Jarvis, so Jarvis can never propose behavior the direct UI wouldn't also produce. New directive shapes in `lib/assistantDirective.js`, new branches in `routes/assistant.js`'s `executeReadTool` (reads) and write-directive handler + approve dispatch (writes).

**Tech Stack:** Node.js/Express (ESM), `node:test` + `node:assert/strict`, no new dependencies.

## Global Constraints

- Read tools execute immediately, no approval. Write tools always produce a `pendingAction` ticket, never auto-executed — same operator-role + session-ownership gated approve route every other write tool uses.
- Scoped to the single-server case only — `create_network`/`create_storage_pool` always call the existing cluster-plan builders with an empty `perMember` array (their own existing behavior for a non-clustered call, not new logic).
- Format-level validation (schema/regex-based) happens BEFORE ticket issuance, producing a tool-error round-trip on failure. Existence-based failures (referenced resource doesn't exist) are deferred to approval time via Incus's own real error.
- `set_instance_profiles` approve-dispatch returns `200` (mutates an existing resource). `create_network`/`create_storage_pool`/`create_profile` return `201` (create a resource) — matching `create_instance`/`create_snapshot`'s convention.
- `description` strings are always SERVER-GENERATED from validated directive data, never LLM prose.
- No update/delete tools for networks, storage pools, or profiles. No `list_networks`/`list_storage_pools` byte fields left unformatted — reuse the existing `formatBytes`.
- No new UI work.

---

### Task 1: Extract `createNetworkWithRollback` from the direct network-create route

**Files:**
- Create: `incus-control/lib/createNetworkAction.js`
- Modify: `incus-control/routes/resourceMgmt.js` (the `POST /api/servers/:serverId/networks` route)
- Test: `incus-control/test/createNetworkAction.test.js`

**Interfaces:**
- Produces: `createNetworkWithRollback(client, type, name, sharedValues) -> Promise<void>` where `client` has `createNetwork(body, target)`/`deleteNetwork(name)`. Calls `buildNetworkCluster(type, name, sharedValues, [])` (empty `perMember`, collapses to one non-clustered step), loops the plan calling `client.createNetwork(step.body, step.target)`, and on any failure calls `client.deleteNetwork(name).catch(() => {})` before re-throwing. This is what Task 5's approve dispatch will call.

- [ ] **Step 1: Write the failing tests**

Create `incus-control/test/createNetworkAction.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';

test('createNetworkWithRollback calls createNetwork once with no target for a non-clustered call', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await createNetworkWithRollback(client, 'bridge', 'br-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'br-jarvis', type: 'bridge', config: {}, description: 'test' }]);
});

test('createNetworkWithRollback rolls back (deletes) when the create step fails', async () => {
  const calls = [];
  const client = {
    createNetwork: async () => { calls.push('create'); throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await assert.rejects(() => createNetworkWithRollback(client, 'bridge', 'br-jarvis', {}), /boom/);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'delete' && c[1] === 'br-jarvis'));
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/createNetworkAction.test.js`
Expected: FAIL — `Cannot find module '../lib/createNetworkAction.js'`

- [ ] **Step 3: Write the implementation**

Create `incus-control/lib/createNetworkAction.js`:

```javascript
// Shared by the direct UI's network-create route and Jarvis's create_network
// write tool, so both produce identical behavior. Extracted verbatim from
// what was previously inline in routes/resourceMgmt.js.
import { buildNetworkCluster } from './networkForm.js';

export async function createNetworkWithRollback(client, type, name, sharedValues) {
  const plan = buildNetworkCluster(type, name, sharedValues, []);
  try {
    for (const step of plan) await client.createNetwork(step.body, step.target);
  } catch (err) {
    await client.deleteNetwork(name).catch(() => {}); // best-effort rollback of the pending network
    throw err;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd incus-control && node --test test/createNetworkAction.test.js`
Expected: PASS, 2/2

- [ ] **Step 5: Update the direct route to use the shared function**

In `incus-control/routes/resourceMgmt.js`, add an import after the existing `import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm, buildNetworkCluster } from '../lib/networkForm.js';` line:

```javascript
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';
```

Replace the `POST /api/servers/:serverId/networks` route body (currently the block from `router.post('/api/servers/:serverId/networks', admin, asyncHandler(async (req, res) => {` through its matching `}));`) with:

```javascript
  router.post('/api/servers/:serverId/networks', admin, asyncHandler(async (req, res) => {
    const { type, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const v = validateNetworkForm(type, { name, ...values }, Array.isArray(perMember) ? perMember : []);
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    if (Array.isArray(perMember) && perMember.length) {
      const plan = buildNetworkCluster(type, name, { description, ...values }, perMember);
      try {
        for (const step of plan) await c.createNetwork(step.body, step.target);
      } catch (err) {
        await c.deleteNetwork(name).catch(() => {});
        throw err;
      }
    } else {
      await createNetworkWithRollback(c, type, name, { description, ...values });
    }
    res.status(201).json({ ok: true, name });
  }));
```

(The clustered/`perMember` branch is left inline exactly as before — `createNetworkWithRollback` only covers the non-clustered case Jarvis uses, per the Global Constraints. This keeps the direct UI's existing clustered-create behavior byte-identical while giving Jarvis's future call a real, shared, tested function for its own case.)

- [ ] **Step 6: Run the existing network-route tests to confirm the extraction is a pure regression**

Run: `cd incus-control && node --test test/network-api.test.js`
Expected: PASS — all 5 existing tests pass unmodified, including `'create rolls back (deleteNetwork) when a step fails'` and `'clustered bridge create: per-member pending (empty) then final'`.

- [ ] **Step 7: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (625 + 2 new = 627).

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add lib/createNetworkAction.js routes/resourceMgmt.js test/createNetworkAction.test.js
git commit -m "refactor(incus-control): extract createNetworkWithRollback (non-clustered case) from the direct network-create route into a shared function"
```

---

### Task 2: Extract `createStoragePoolWithRollback` from the direct storage-pool-create route

**Files:**
- Create: `incus-control/lib/createStoragePoolAction.js`
- Modify: `incus-control/routes/resourceMgmt.js` (the `POST /api/servers/:serverId/storage-pools` route)
- Test: `incus-control/test/createStoragePoolAction.test.js`

**Interfaces:**
- Produces: `createStoragePoolWithRollback(client, driver, name, sharedValues) -> Promise<void>` — same shape as Task 1's `createNetworkWithRollback`, for storage pools. This is what Task 6's approve dispatch will call.

- [ ] **Step 1: Write the failing tests**

Create `incus-control/test/createStoragePoolAction.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';

test('createStoragePoolWithRollback calls createStoragePool once with no target for a non-clustered call', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'pool-jarvis', driver: 'dir', config: {}, description: 'test' }]);
});

test('createStoragePoolWithRollback rolls back (deletes) when the create step fails', async () => {
  const calls = [];
  const client = {
    createStoragePool: async () => { calls.push('create'); throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await assert.rejects(() => createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', {}), /boom/);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'delete' && c[1] === 'pool-jarvis'));
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/createStoragePoolAction.test.js`
Expected: FAIL — `Cannot find module '../lib/createStoragePoolAction.js'`

- [ ] **Step 3: Write the implementation**

Create `incus-control/lib/createStoragePoolAction.js`:

```javascript
// Shared by the direct UI's storage-pool-create route and Jarvis's
// create_storage_pool write tool, so both produce identical behavior.
// Extracted verbatim from what was previously inline in routes/resourceMgmt.js.
import { buildClusterCreate } from './storagePoolForm.js';

export async function createStoragePoolWithRollback(client, driver, name, sharedValues) {
  const plan = buildClusterCreate(driver, name, sharedValues, []);
  try {
    for (const step of plan) await client.createStoragePool(step.body, step.target);
  } catch (err) {
    await client.deleteStoragePool(name).catch(() => {}); // best-effort rollback of the pending pool
    throw err;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd incus-control && node --test test/createStoragePoolAction.test.js`
Expected: PASS, 2/2

- [ ] **Step 5: Update the direct route to use the shared function**

In `incus-control/routes/resourceMgmt.js`, add an import after the existing `import { createNetworkWithRollback } from '../lib/createNetworkAction.js';` line (added in Task 1):

```javascript
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';
```

Replace the `POST /api/servers/:serverId/storage-pools` route body with:

```javascript
  router.post('/api/servers/:serverId/storage-pools', admin, asyncHandler(async (req, res) => {
    const { driver, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const v = validatePoolForm(driver, { name, ...values });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    if (Array.isArray(perMember) && perMember.length) {
      const plan = buildClusterCreate(driver, name, { description, ...values }, perMember);
      try {
        for (const step of plan) await c.createStoragePool(step.body, step.target);
      } catch (err) {
        await c.deleteStoragePool(name).catch(() => {});
        throw err;
      }
    } else {
      await createStoragePoolWithRollback(c, driver, name, { description, ...values });
    }
    res.status(201).json({ ok: true, name });
  }));
```

- [ ] **Step 6: Run the existing storage-pool-route tests to confirm the extraction is a pure regression**

Run: `cd incus-control && node --test test/storage-pool-api.test.js`
Expected: PASS — all 5 existing tests pass unmodified, including `'create rolls back (delete) when a step fails; validation + admin gating'` and `'clustered create issues per-member pending calls then final'`.

- [ ] **Step 7: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (627 + 2 new = 629).

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add lib/createStoragePoolAction.js routes/resourceMgmt.js test/createStoragePoolAction.test.js
git commit -m "refactor(incus-control): extract createStoragePoolWithRollback (non-clustered case) from the direct storage-pool-create route into a shared function"
```

---

### Task 3: Read tools — `list_networks`, `list_storage_pools`, `list_profiles`

**Files:**
- Create: `incus-control/lib/assembleStoragePools.js`
- Modify: `incus-control/routes/health.js` (use the extracted function instead of its local one)
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, `executeReadTool`)
- Test: `incus-control/test/assembleStoragePools.test.js`
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `client.listNetworks()`, `client.listStoragePools()`, `client.listProfiles()`, `client.storagePoolResources(name)` (all in `lib/incusClient.js`, already exist); `normalizeNetwork`/`normalizePool`/`normalizeProfile` (`lib/health.js`, already exist); the existing `formatBytes`.
- Produces: `assembleStoragePools(client) -> Promise<Array<{name, driver, used, total}>>` (extracted from `routes/health.js`'s local `assemblePools`, byte-identical logic) — consumed by both `routes/health.js` and this task's `list_storage_pools` branch. `parseDirective(replyText)` now also returns, for valid blocks: `{ directive: { type: 'read', tool: 'list_networks'|'list_storage_pools'|'list_profiles', server: string }, visibleText }`.

- [ ] **Step 1: Write the failing test for the extracted `assembleStoragePools`**

Create `incus-control/test/assembleStoragePools.test.js`:

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';

test('assembleStoragePools normalizes each pool with its space usage', async () => {
  const client = {
    listStoragePools: async () => [{ name: 'default', driver: 'dir' }],
    storagePoolResources: async () => ({ space: { used: 1073741824, total: 10737418240 } }),
  };
  const result = await assembleStoragePools(client);
  assert.deepEqual(result, [{ name: 'default', driver: 'dir', used: 1073741824, total: 10737418240 }]);
});

test('assembleStoragePools tolerates a storagePoolResources failure for one pool (empty space, not a thrown error)', async () => {
  const client = {
    listStoragePools: async () => [{ name: 'broken', driver: 'zfs' }],
    storagePoolResources: async () => { throw new Error('unreachable'); },
  };
  const result = await assembleStoragePools(client);
  assert.deepEqual(result, [{ name: 'broken', driver: 'zfs', used: 0, total: 0 }]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd incus-control && node --test test/assembleStoragePools.test.js`
Expected: FAIL — `Cannot find module '../lib/assembleStoragePools.js'`

- [ ] **Step 3: Write the implementation**

Create `incus-control/lib/assembleStoragePools.js`:

```javascript
// Shared by the direct UI's health/resources routes and Jarvis's
// list_storage_pools read tool. Extracted verbatim from what was previously
// a local closure (assemblePools) inside routes/health.js.
import { normalizePool } from './health.js';

export async function assembleStoragePools(client) {
  const list = await client.listStoragePools();
  const out = [];
  for (const p of (Array.isArray(list) ? list : [])) {
    let space = {};
    try { const r = await client.storagePoolResources(p.name); space = (r && r.space) || {}; } catch { space = {}; }
    out.push(normalizePool(p, space));
  }
  return out;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd incus-control && node --test test/assembleStoragePools.test.js`
Expected: PASS, 2/2

- [ ] **Step 5: Update `routes/health.js` to use the extracted function**

In `incus-control/routes/health.js`, replace the entire file with:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeHostResources, normalizeNetwork, normalizeProfile } from '../lib/health.js';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';

export function healthRoutes({ getServerStore, clientFactory }) {
  const router = Router();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  router.get('/api/servers/:serverId/health', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [resources, pools] = await Promise.all([c.getResources(), assembleStoragePools(c)]);
    let version = '';
    try { const info = await c.serverInfo(); version = (info.environment && info.environment.server_version) || ''; } catch { /* leave blank */ }
    res.json({ ...normalizeHostResources(resources), pools, version });
  }));

  router.get('/api/servers/:serverId/resources', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [nets, pools, profs] = await Promise.all([c.listNetworks(), assembleStoragePools(c), c.listProfiles()]);
    res.json({
      networks: (Array.isArray(nets) ? nets : []).map(normalizeNetwork),
      pools,
      profiles: (Array.isArray(profs) ? profs : []).map(normalizeProfile),
    });
  }));

  return router;
}
```

- [ ] **Step 6: Run the existing health-route tests to confirm the extraction is a pure regression**

Run: `cd incus-control && node --test test/health-api.test.js`
Expected: PASS — all existing tests pass unmodified. (If no file named exactly `test/health-api.test.js` exists, run `cd incus-control && node --test` and confirm 0 failures — the point of this step is confirming the extraction changed nothing observable, whatever the covering test file is actually named.)

- [ ] **Step 7: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the existing `list_cluster_members`-related tests):

```javascript
test('a valid list_networks read directive is parsed', () => {
  const reply = 'Checking networks.\n```jarvis-action\n{"type":"read","tool":"list_networks","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_networks', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking networks.');
});

test('a list_networks directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_networks"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_storage_pools read directive is parsed', () => {
  const reply = 'Checking pools.\n```jarvis-action\n{"type":"read","tool":"list_storage_pools","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_storage_pools', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking pools.');
});

test('a list_storage_pools directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_storage_pools"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_profiles read directive is parsed', () => {
  const reply = 'Checking profiles.\n```jarvis-action\n{"type":"read","tool":"list_profiles","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_profiles', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking profiles.');
});

test('a list_profiles directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_profiles"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});
```

- [ ] **Step 8: Run the directive tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 6 new tests fail because `validate()` doesn't recognize any of the three tools yet.

- [ ] **Step 9: Implement the directive-validation changes**

In `incus-control/lib/assistantDirective.js`, add three new branches in `validate()` immediately after the existing `list_cluster_members` branch (i.e. right after its closing `}` and before the `create_instance` branch):

```javascript
  if (parsed.type === 'read' && parsed.tool === 'list_networks') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_networks', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_storage_pools') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_storage_pools', server: parsed.server };
  }
  if (parsed.type === 'read' && parsed.tool === 'list_profiles') {
    if (!isNonEmptyString(parsed.server)) return null;
    return { type: 'read', tool: 'list_profiles', server: parsed.server };
  }
```

- [ ] **Step 10: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 6 new ones.

- [ ] **Step 11: Write the failing chat-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `list_cluster_members`-related chat tests):

```javascript
test('POST /api/assistant/chat executes a list_networks read directive', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_networks","server":"tardis-lab"}\n```';
      return 'tardis-lab has one network: br0 (bridge).';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true, description: '' }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what networks does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"br0"/);
  assert.match(toolResultMessage.content, /"type":"bridge"/);
});

test('POST /api/assistant/chat executes a list_storage_pools read directive, formatting used/total in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_storage_pools","server":"tardis-lab"}\n```';
      return 'tardis-lab has one storage pool: default, using 1.0 GiB of 10.0 GiB.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listStoragePools: async () => [{ name: 'default', driver: 'dir' }],
    storagePoolResources: async () => ({ space: { used: 1073741824, total: 10737418240 } }),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what storage pools does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"used":"1\.0 GiB"/);
  assert.match(toolResultMessage.content, /"total":"10\.0 GiB"/);
  assert.doesNotMatch(toolResultMessage.content, /1073741824/);
});

test('POST /api/assistant/chat executes a list_profiles read directive', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_profiles","server":"tardis-lab"}\n```';
      return 'tardis-lab has one profile: default, used by 3 instances.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listProfiles: async () => [{ name: 'default', description: '', used_by: ['/1.0/instances/a', '/1.0/instances/b', '/1.0/instances/c'] }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what profiles does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"default"/);
  assert.match(toolResultMessage.content, /"usedBy":3/);
});
```

- [ ] **Step 12: Run the chat-route tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 3 new tests fail because `executeReadTool` doesn't recognize any of the three tools yet.

- [ ] **Step 13: Implement the `executeReadTool` branches**

In `incus-control/routes/assistant.js`, add two new imports after the existing `import { normalizeMember } from '../lib/clusterView.js';` line:

```javascript
import { normalizeNetwork, normalizeProfile } from '../lib/health.js';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';
```

Add three new branches inside `executeReadTool`'s `try` block, immediately after the existing `list_cluster_members` block (i.e. after its closing `}`, before the `// listInstances() uses recursion=2` comment):

```javascript
    if (directive.tool === 'list_networks') {
      const nets = await client.listNetworks();
      return (Array.isArray(nets) ? nets : []).map(normalizeNetwork);
    }
    if (directive.tool === 'list_storage_pools') {
      const pools = await assembleStoragePools(client);
      return pools.map((p) => ({ ...p, used: formatBytes(p.used), total: formatBytes(p.total) }));
    }
    if (directive.tool === 'list_profiles') {
      const profs = await client.listProfiles();
      return (Array.isArray(profs) ? profs : []).map(normalizeProfile);
    }
```

- [ ] **Step 14: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the three new read tools. Replace the existing string entirely with this (only change: three new shapes inserted right after `list_cluster_members`'s description and before `create_instance`'s description):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 15: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 9 new ones.

- [ ] **Step 16: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (629 + 2 [assembleStoragePools] + 9 = 640).

- [ ] **Step 17: Commit**

```bash
cd incus-control
git add lib/assembleStoragePools.js routes/health.js lib/assistantDirective.js routes/assistant.js test/assembleStoragePools.test.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): list_networks, list_storage_pools, list_profiles read tools — Jarvis can now see a server's networks, storage pools, and profiles"
```

---

### Task 4: Write tool — `set_instance_profiles`

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (`JARVIS_ACTION_INSTRUCTIONS`, a new `describeSetProfilesAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `client.patchInstance(name, {profiles})` (`lib/incusClient.js`, already exists — used by the direct `PUT .../instances/:name/profiles` route).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'write', tool: 'set_instance_profiles', server, instance, profiles: string[] }, visibleText }`. Pending-action tickets for this kind carry `{ kind: 'set_instance_profiles', userId, serverId, instance, profiles, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `list_profiles`-related tests from Task 3):

```javascript
test('a valid set_instance_profiles write directive is parsed', () => {
  const reply = 'I will set that.\n```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'set_instance_profiles', server: 'tardis-lab', instance: 'myapp', profiles: ['default', 'high-cpu'] });
  assert.equal(result.visibleText, 'I will set that.');
});

test('a set_instance_profiles directive missing server or instance, or with an invalid profiles array, is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","instance":"myapp","profiles":["default"]}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","profiles":["default"]}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const notArray = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":"default"}\n```';
  assert.equal(parseDirective(notArray).directive, null);
  const empty = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":[]}\n```';
  assert.equal(parseDirective(empty).directive, null);
  const badElement = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default",1]}\n```';
  assert.equal(parseDirective(badElement).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — both new tests fail because `validate()` doesn't recognize `set_instance_profiles` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the existing `delete_instance` branch (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'set_instance_profiles') {
    if (!isNonEmptyString(parsed.server) || !isNonEmptyString(parsed.instance)) return null;
    if (!isStringArray(parsed.profiles) || parsed.profiles.length === 0 || !parsed.profiles.every((p) => p.length > 0)) return null;
    return { type: 'write', tool: 'set_instance_profiles', server: parsed.server, instance: parsed.instance, profiles: parsed.profiles };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 2 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `delete_instance`-related chat test):

```javascript
test('POST /api/assistant/chat proposes a set_instance_profiles write directive as a pendingAction instead of executing it', async () => {
  const patchCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I will set that.\n```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ patchInstance: async (name, body) => { patchCalls.push({ name, body }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'attach high-cpu to myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I will set that.');
  assert.equal(res.body.pendingAction.description, 'Set profiles for "myapp" to [default, high-cpu] on tardis-lab');
  assert.equal(patchCalls.length, 0);
});

test('POST /api/assistant/actions/:id/approve dispatches a set_instance_profiles ticket to client.patchInstance and returns 200', async () => {
  const patchCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ patchInstance: async (name, body) => { patchCalls.push({ name, body }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'attach high-cpu to myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp' });
  assert.equal(patchCalls.length, 1);
  assert.deepEqual(patchCalls[0], { name: 'myapp', body: { profiles: ['default', 'high-cpu'] } });
});
```

- [ ] **Step 6: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — both new tests fail because `routes/assistant.js` doesn't dispatch `set_instance_profiles` yet.

- [ ] **Step 7: Implement `describeSetProfilesAction`, the write-directive branch, and the approve dispatch**

In `incus-control/routes/assistant.js`, add one new function immediately after the existing `describeDeleteInstanceAction` function:

```javascript
function describeSetProfilesAction(instanceName, profiles, serverName) {
  return `Set profiles for "${instanceName}" to [${profiles.join(', ')}] on ${serverName}`;
}
```

Add a new branch inside `POST /api/assistant/chat`'s `if (directive.type === 'write') { ... }` block, immediately after the existing `if (directive.tool === 'delete_instance') { ... }` block (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'set_instance_profiles') {
          const description = describeSetProfilesAction(directive.instance, directive.profiles, server.name);
          const id = getPendingActionTickets().issue({ kind: 'set_instance_profiles', userId: req.session.userId, serverId: server.id, instance: directive.instance, profiles: directive.profiles, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

Add a new branch inside `POST /api/assistant/actions/:id/approve`, immediately after the existing `if (data.kind === 'delete_instance') { ... }` block (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'set_instance_profiles') {
      await client.patchInstance(data.instance, { profiles: data.profiles });
      return res.status(200).json({ ok: true, name: data.instance });
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new write tool. Replace the existing string entirely with this (only change: `set_instance_profiles` inserted right after `list_profiles`'s description and before `create_instance`'s description):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (640 + 4 new = 644).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): set_instance_profiles write tool — Jarvis can now propose attaching profiles to an instance"
```

---

### Task 5: Write tool — `create_network`

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (imports, `JARVIS_ACTION_INSTRUCTIONS`, a new `describeCreateNetworkAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `createNetworkWithRollback(client, type, name, sharedValues)` from Task 1 (`lib/createNetworkAction.js`); the existing `validateNetworkForm(type, values, perMember)` and `NETWORK_TYPES` (`lib/networkForm.js`).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'write', tool: 'create_network', server, spec: {type, name, description, values} }, visibleText }`. Pending-action tickets for this kind carry `{ kind: 'create_network', userId, serverId, spec, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `set_instance_profiles`-related tests from Task 4):

```javascript
test('a valid create_network write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_network', server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {} } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_network directive with an unknown type, missing server, or missing spec.name is invalid', () => {
  const badType = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"vxlan","name":"br-jarvis"}}\n```';
  assert.equal(parseDirective(badType).directive, null);
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_network","spec":{"type":"bridge","name":"br-jarvis"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge"}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_network directive defaults description to empty string and values to {} when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { type: 'bridge', name: 'br-jarvis', description: '', values: {} });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 3 new tests fail because `validate()` doesn't recognize `create_network` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new import at the top of the file, after the existing header comment block and before `const FENCE_RE = ...`:

```javascript
import { NETWORK_TYPES } from './networkForm.js';
```

Add a new branch in `validate()` immediately after the `set_instance_profiles` branch added in Task 4 (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_network') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!NETWORK_TYPES.includes(spec.type)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    return { type: 'write', tool: 'create_network', server: parsed.server, spec: { type: spec.type, name: spec.name, description: spec.description || '', values: spec.values || {} } };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 3 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the existing `set_instance_profiles`-related tests from Task 4):

```javascript
test('POST /api/assistant/chat proposes a create_network write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async (body, target) => { createCalls.push({ body, target }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create bridge network "br-jarvis" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_network proposal (bad values for the driver-specific form) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","values":{}}}\n```';
      return 'That network needs a parent interface — which one should I use?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That network needs a parent interface — which one should I use?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_network ticket to createNetworkWithRollback and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'br-jarvis' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
  assert.equal(createCalls[0].body.name, 'br-jarvis');
  assert.equal(createCalls[0].body.type, 'bridge');
});
```

- [ ] **Step 6: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 3 new tests fail because `routes/assistant.js` doesn't handle `create_network` yet.

- [ ] **Step 7: Implement `describeCreateNetworkAction`, validation-before-ticket, the write-directive branch, and the approve dispatch**

In `incus-control/routes/assistant.js`, add two new imports after the existing `import { deleteInstanceWithStop } from '../lib/deleteInstance.js';` line:

```javascript
import { validateNetworkForm } from '../lib/networkForm.js';
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';
```

(`NETWORK_TYPES` is NOT needed here — it's only used inside `lib/assistantDirective.js`'s own `validate()`, added in Step 3 above. Only `validateNetworkForm` is needed in `routes/assistant.js`.)

Add one new function immediately after the existing `describeSetProfilesAction` function (added in Task 4):

```javascript
function describeCreateNetworkAction(type, name, serverName) {
  return `Create ${type} network "${name}" on ${serverName}`;
}
```

Add a new branch inside `POST /api/assistant/chat`'s `if (directive.type === 'write') { ... }` block, immediately after the `set_instance_profiles` branch added in Task 4 (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'create_network') {
          const v = validateNetworkForm(directive.spec.type, { name: directive.spec.name, ...directive.spec.values }, []);
          if (!v.ok) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
            continue;
          }
          const description = describeCreateNetworkAction(directive.spec.type, directive.spec.name, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_network', userId: req.session.userId, serverId: server.id, spec: directive.spec, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

Add a new branch inside `POST /api/assistant/actions/:id/approve`, immediately after the `set_instance_profiles` branch added in Task 4 (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'create_network') {
      await createNetworkWithRollback(client, data.spec.type, data.spec.name, { description: data.spec.description, ...data.spec.values });
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new write tool. Replace the existing string entirely with this (only change: `create_network` inserted right after `set_instance_profiles`'s description and before `create_instance`'s description, listing the valid types):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"create_network","server":"<server name>","spec":{"type":"bridge"|"ovn"|"macvlan"|"physical","name":"<name>","description":"<optional>","values":{}}} to PROPOSE creating a network — "type" MUST be one of exactly those four values, "values" holds type-specific fields (fill in ONLY fields the human specified or that are clearly implied — never invent a placeholder value for a field you don\'t actually know); {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 6 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (644 + 6 new = 650).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): create_network write tool — Jarvis can now propose creating a network, via the same validated path as the direct UI"
```

---

### Task 6: Write tool — `create_storage_pool`

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (imports, `JARVIS_ACTION_INSTRUCTIONS`, a new `describeCreateStoragePoolAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: `createStoragePoolWithRollback(client, driver, name, sharedValues)` from Task 2 (`lib/createStoragePoolAction.js`); the existing `validatePoolForm(driver, values)` and `POOL_DRIVERS` (`lib/storagePoolForm.js`).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'write', tool: 'create_storage_pool', server, spec: {driver, name, description, values} }, visibleText }`. Pending-action tickets for this kind carry `{ kind: 'create_storage_pool', userId, serverId, spec, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `create_network`-related tests from Task 5):

```javascript
test('a valid create_storage_pool write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_storage_pool', server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {} } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_storage_pool directive with an unknown driver, missing server, or missing spec.name is invalid', () => {
  const badDriver = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"nfs","name":"pool-jarvis"}}\n```';
  assert.equal(parseDirective(badDriver).directive, null);
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","spec":{"driver":"dir","name":"pool-jarvis"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir"}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_storage_pool directive defaults description to empty string and values to {} when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { driver: 'dir', name: 'pool-jarvis', description: '', values: {} });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 3 new tests fail because `validate()` doesn't recognize `create_storage_pool` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new import alongside the existing `import { NETWORK_TYPES } from './networkForm.js';` line (added in Task 5):

```javascript
import { POOL_DRIVERS } from './storagePoolForm.js';
```

Add a new branch in `validate()` immediately after the `create_network` branch added in Task 5 (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_storage_pool') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!POOL_DRIVERS.includes(spec.driver)) return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('values' in spec && (typeof spec.values !== 'object' || spec.values === null || Array.isArray(spec.values))) return null;
    return { type: 'write', tool: 'create_storage_pool', server: parsed.server, spec: { driver: spec.driver, name: spec.name, description: spec.description || '', values: spec.values || {} } };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 3 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the `create_network`-related tests from Task 5):

```javascript
test('POST /api/assistant/chat proposes a create_storage_pool write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async (body, target) => { createCalls.push({ body, target }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a dir storage pool called pool-jarvis' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create dir storage pool "pool-jarvis" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_storage_pool proposal (missing required driver-specific field) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"ceph","name":"cephpool","values":{}}}\n```';
      return 'That pool needs an OSD pool name — which one should I use?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a ceph pool called cephpool' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That pool needs an OSD pool name — which one should I use?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_storage_pool ticket to createStoragePoolWithRollback and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a dir storage pool called pool-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'pool-jarvis' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
  assert.equal(createCalls[0].body.name, 'pool-jarvis');
  assert.equal(createCalls[0].body.driver, 'dir');
});
```

- [ ] **Step 6: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 3 new tests fail because `routes/assistant.js` doesn't handle `create_storage_pool` yet.

- [ ] **Step 7: Implement `describeCreateStoragePoolAction`, validation-before-ticket, the write-directive branch, and the approve dispatch**

In `incus-control/routes/assistant.js`, add two new imports after the existing `import { createNetworkWithRollback } from '../lib/createNetworkAction.js';` line (added in Task 5):

```javascript
import { validatePoolForm } from '../lib/storagePoolForm.js';
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';
```

Add one new function immediately after the existing `describeCreateNetworkAction` function (added in Task 5):

```javascript
function describeCreateStoragePoolAction(driver, name, serverName) {
  return `Create ${driver} storage pool "${name}" on ${serverName}`;
}
```

Add a new branch inside `POST /api/assistant/chat`'s `if (directive.type === 'write') { ... }` block, immediately after the `create_network` branch added in Task 5 (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'create_storage_pool') {
          const v = validatePoolForm(directive.spec.driver, { name: directive.spec.name, ...directive.spec.values });
          if (!v.ok) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: v.errors.join('; ') })}` }];
            continue;
          }
          const description = describeCreateStoragePoolAction(directive.spec.driver, directive.spec.name, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_storage_pool', userId: req.session.userId, serverId: server.id, spec: directive.spec, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

Add a new branch inside `POST /api/assistant/actions/:id/approve`, immediately after the `create_network` branch added in Task 5 (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'create_storage_pool') {
      await createStoragePoolWithRollback(client, data.spec.driver, data.spec.name, { description: data.spec.description, ...data.spec.values });
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new write tool. Replace the existing string entirely with this (only change: `create_storage_pool` inserted right after `create_network`'s description and before `create_instance`'s description, listing the valid drivers):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"create_network","server":"<server name>","spec":{"type":"bridge"|"ovn"|"macvlan"|"physical","name":"<name>","description":"<optional>","values":{}}} to PROPOSE creating a network — "type" MUST be one of exactly those four values, "values" holds type-specific fields (fill in ONLY fields the human specified or that are clearly implied — never invent a placeholder value for a field you don\'t actually know); {"type":"write","tool":"create_storage_pool","server":"<server name>","spec":{"driver":"dir"|"btrfs"|"zfs"|"lvm"|"ceph","name":"<name>","description":"<optional>","values":{}}} to PROPOSE creating a storage pool — "driver" MUST be one of exactly those five values, "values" holds driver-specific fields (same "never invent a placeholder" rule as create_network); {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 6 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (650 + 6 new = 656).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): create_storage_pool write tool — Jarvis can now propose creating a storage pool, via the same validated path as the direct UI"
```

---

### Task 7: Write tool — `create_profile`

**Files:**
- Modify: `incus-control/lib/assistantDirective.js` (the `validate()` function)
- Modify: `incus-control/routes/assistant.js` (imports, `JARVIS_ACTION_INSTRUCTIONS`, a new `describeCreateProfileAction` function, the write-directive branch, the approve route)
- Test: `incus-control/test/assistant-directive.test.js`
- Test: `incus-control/test/assistant-api.test.js`

**Interfaces:**
- Consumes: the existing `validateProfile({name, devices}, opts)`, `buildDevices(list)` (`lib/profileForm.js`); the existing `validateConfigEdit({description, cpu, memory, config})` (throws on bad input, `e.expose=true`, `e.statusCode=400`), `mergeConfig(currentConfig, intent)` (`lib/instanceConfig.js`); `client.createProfile(body)` (`lib/incusClient.js`, already exists).
- Produces: `parseDirective(replyText)` now also returns, for a valid block: `{ directive: { type: 'write', tool: 'create_profile', server, spec: {name, description, cpu, memory, config, devices} }, visibleText }`. Pending-action tickets for this kind carry `{ kind: 'create_profile', userId, serverId, spec, description }`.

- [ ] **Step 1: Write the failing directive-validation tests**

Add to `incus-control/test/assistant-directive.test.js` (append after the `create_storage_pool`-related tests from Task 6):

```javascript
test('a valid create_profile write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_profile', server: 'tardis-lab', spec: { name: 'high-cpu', description: '', cpu: '4', memory: '', config: {}, devices: [] } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_profile directive missing server or spec.name is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_profile","spec":{"name":"high-cpu"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_profile directive defaults description/cpu/memory to empty strings and config/devices to {}/[] when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { name: 'high-cpu', description: '', cpu: '', memory: '', config: {}, devices: [] });
});

test('a create_profile directive with a non-array devices field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","devices":"nic"}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: FAIL — all 4 new tests fail because `validate()` doesn't recognize `create_profile` yet.

- [ ] **Step 3: Implement the directive-validation change**

In `incus-control/lib/assistantDirective.js`, add a new branch in `validate()` immediately after the `create_storage_pool` branch added in Task 6 (i.e. right after its closing `}` and before the final `return null;`):

```javascript
  if (parsed.type === 'write' && parsed.tool === 'create_profile') {
    if (!isNonEmptyString(parsed.server)) return null;
    const spec = parsed.spec;
    if (!spec || typeof spec !== 'object') return null;
    if (!isNonEmptyString(spec.name)) return null;
    if ('description' in spec && typeof spec.description !== 'string') return null;
    if ('cpu' in spec && typeof spec.cpu !== 'string') return null;
    if ('memory' in spec && typeof spec.memory !== 'string') return null;
    if ('config' in spec && (typeof spec.config !== 'object' || spec.config === null || Array.isArray(spec.config))) return null;
    if ('devices' in spec && !Array.isArray(spec.devices)) return null;
    return { type: 'write', tool: 'create_profile', server: parsed.server, spec: { name: spec.name, description: spec.description || '', cpu: spec.cpu || '', memory: spec.memory || '', config: spec.config || {}, devices: spec.devices || [] } };
  }
```

- [ ] **Step 4: Run the directive tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js`
Expected: PASS, all tests including the 4 new ones.

- [ ] **Step 5: Write the failing chat-route and approve-route tests**

Add to `incus-control/test/assistant-api.test.js` (append near the `create_storage_pool`-related tests from Task 6):

```javascript
test('POST /api/assistant/chat proposes a create_profile write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async (body) => { createCalls.push(body); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a high-cpu profile with 4 cores' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create profile "high-cpu" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_profile proposal (bad cpu format) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"bad-cpu","cpu":"not-a-number"}}\n```';
      return 'That CPU value is not valid — how many cores would you like?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a profile called bad-cpu with weird cpu' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That CPU value is not valid — how many cores would you like?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_profile ticket to client.createProfile with merged config and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async (body) => { createCalls.push(body); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a high-cpu profile with 4 cores' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'high-cpu' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'high-cpu');
  assert.equal(createCalls[0].config['limits.cpu'], '4');
});
```

- [ ] **Step 6: Run the tests to verify they fail**

Run: `cd incus-control && node --test test/assistant-api.test.js`
Expected: FAIL — all 3 new tests fail because `routes/assistant.js` doesn't handle `create_profile` yet.

- [ ] **Step 7: Implement `describeCreateProfileAction`, validation-before-ticket, the write-directive branch, and the approve dispatch**

In `incus-control/routes/assistant.js`, add two new imports after the existing `import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';` line (added in Task 6):

```javascript
import { validateProfile, buildDevices } from '../lib/profileForm.js';
import { validateConfigEdit, mergeConfig } from '../lib/instanceConfig.js';
```

Add one new function immediately after the existing `describeCreateStoragePoolAction` function (added in Task 6):

```javascript
function describeCreateProfileAction(name, serverName) {
  return `Create profile "${name}" on ${serverName}`;
}
```

Add a new branch inside `POST /api/assistant/chat`'s `if (directive.type === 'write') { ... }` block, immediately after the `create_storage_pool` branch added in Task 6 (i.e. after its closing `}`, before the `if (!isValidInstanceName(directive.spec.name))` line):

```javascript
        if (directive.tool === 'create_profile') {
          const pv = validateProfile({ name: directive.spec.name, devices: directive.spec.devices });
          if (!pv.ok) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: pv.errors.join('; ') })}` }];
            continue;
          }
          try {
            validateConfigEdit({ description: directive.spec.description, cpu: directive.spec.cpu, memory: directive.spec.memory, config: directive.spec.config });
          } catch (e) {
            loopMessages = [...loopMessages, { role: 'assistant', content: rawReply }, { role: 'user', content: `[Tool result] ${JSON.stringify({ error: e.expose ? e.message : 'invalid profile configuration' })}` }];
            continue;
          }
          const description = describeCreateProfileAction(directive.spec.name, server.name);
          const id = getPendingActionTickets().issue({ kind: 'create_profile', userId: req.session.userId, serverId: server.id, spec: directive.spec, description });
          return res.json({ reply: visibleText, trimmed, pendingAction: { id, description } });
        }
```

Add a new branch inside `POST /api/assistant/actions/:id/approve`, immediately after the `create_storage_pool` branch added in Task 6 (i.e. after its closing `}`, before `await client.createInstance(data.spec);`):

```javascript
    if (data.kind === 'create_profile') {
      const intent = validateConfigEdit({ description: data.spec.description, cpu: data.spec.cpu, memory: data.spec.memory, config: data.spec.config });
      await client.createProfile({ name: data.spec.name, description: intent.description ?? data.spec.description ?? '', config: mergeConfig({}, intent), devices: buildDevices(data.spec.devices) });
      return res.status(201).json({ ok: true, name: data.spec.name });
    }
```

- [ ] **Step 8: Update the system prompt**

In `incus-control/routes/assistant.js`, update `JARVIS_ACTION_INSTRUCTIONS` to describe the new write tool. Replace the existing string entirely with this (only change: `create_profile` inserted right after `create_storage_pool`'s description and before `create_instance`'s description):

```javascript
const JARVIS_ACTION_INSTRUCTIONS = ' You can also access live, specific data or propose an action by emitting EXACTLY ONE fenced ```jarvis-action code block containing JSON, in one of these shapes: {"type":"read","tool":"list_instances","server":"<server name>"} to list instances on a server; {"type":"read","tool":"get_instance","server":"<server name>","instance":"<instance name>"} for one instance\'s detail; {"type":"read","tool":"list_snapshots","server":"<server name>","instance":"<instance name>"} to list an instance\'s existing snapshots; {"type":"read","tool":"list_images","server":"<server name>"} to list images already cached/uploaded on a server; {"type":"read","tool":"search_remote_images","server":"<server name>","query":"<search keyword>"} to search the remote image catalog — "query" is REQUIRED (never omit it or invent a placeholder), use a real keyword the human mentioned or a reasonable interpretation of their request (e.g. "ubuntu" for "what Ubuntu images are available"); {"type":"read","tool":"list_cluster_members","server":"<server name>"} to list a server\'s cluster membership — ALWAYS call this tool when asked about cluster membership or status, even if the server\'s own name contains the word "cluster" (a server\'s NAME is just a label chosen by a human, never proof of its actual clustering state) — the tool returns {"enabled":false} if the server genuinely is not part of a cluster, which is normal, not an error, but that must come from calling the tool, never assumed from the name; {"type":"read","tool":"list_networks","server":"<server name>"} to list a server\'s networks; {"type":"read","tool":"list_storage_pools","server":"<server name>"} to list a server\'s storage pools; {"type":"read","tool":"list_profiles","server":"<server name>"} to list a server\'s profiles; {"type":"write","tool":"set_instance_profiles","server":"<server name>","instance":"<instance name>","profiles":["<profile name>", "..."]} to PROPOSE replacing an instance\'s attached profile list with the given REAL profile names (from a prior list_profiles read — never invent one), in the exact order they should apply; {"type":"write","tool":"create_network","server":"<server name>","spec":{"type":"bridge"|"ovn"|"macvlan"|"physical","name":"<name>","description":"<optional>","values":{}}} to PROPOSE creating a network — "type" MUST be one of exactly those four values, "values" holds type-specific fields (fill in ONLY fields the human specified or that are clearly implied — never invent a placeholder value for a field you don\'t actually know); {"type":"write","tool":"create_storage_pool","server":"<server name>","spec":{"driver":"dir"|"btrfs"|"zfs"|"lvm"|"ceph","name":"<name>","description":"<optional>","values":{}}} to PROPOSE creating a storage pool — "driver" MUST be one of exactly those five values, "values" holds driver-specific fields (same "never invent a placeholder" rule as create_network); {"type":"write","tool":"create_profile","server":"<server name>","spec":{"name":"<name>","description":"<optional>","cpu":"<optional core count>","memory":"<optional, e.g. 2GB>","config":{},"devices":[]}} to PROPOSE creating a profile — OMIT "cpu"/"memory"/"config"/"devices" entirely rather than filling them with placeholder values when you don\'t have real ones; {"type":"write","tool":"create_instance","server":"<server name>","spec":{"name":"<name>","type":"container"|"virtual-machine","image":"<image alias>"}} to PROPOSE creating an instance; {"type":"write","tool":"create_snapshot","server":"<server name>","instance":"<instance name>","spec":{"name":"<optional snapshot name>"}} to PROPOSE snapshotting an existing instance — "spec" (or "spec.name") may be omitted entirely and a timestamped name will be generated automatically, so only include a name when the human specifies one or a clearly-appropriate one is obvious from context (e.g. "before-upgrade" when the human says they are about to upgrade something); snapshots are always stateless, there is no "stateful" field to set; {"type":"write","tool":"delete_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE deleting an existing snapshot (irreversible); {"type":"write","tool":"restore_snapshot","server":"<server name>","instance":"<instance name>","snapshot":"<snapshot name>"} to PROPOSE restoring an instance to an existing snapshot — this OVERWRITES the instance\'s current state, so only propose it when the human clearly wants that; {"type":"write","tool":"start_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE starting a stopped instance; {"type":"write","tool":"stop_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE gracefully stopping a running instance; {"type":"write","tool":"restart_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE restarting an instance; or {"type":"write","tool":"delete_instance","server":"<server name>","instance":"<instance name>"} to PROPOSE permanently deleting an instance — this destroys the instance AND ALL of its snapshots, stopping it first if it is running, so only propose it when the human clearly wants full removal, never as a casual suggestion. For "create_instance", "spec" may also include "profiles" (an array of REAL profile names you already know exist, e.g. from a prior read — never invent or copy a placeholder name), "cpu", and "memory", but OMIT any of these fields entirely rather than filling them with a placeholder value when you don\'t have a real one to use. A write directive is NEVER executed automatically, a human must approve it, so write freely when it would help, and briefly say what you\'re proposing in your own words alongside the block. Only emit a directive when you actually need it — most questions can be answered from the fleet snapshot above without one. The "server" field must be one of the exact, quoted server names already listed in the fleet snapshot above (e.g. if the snapshot shows - "Incus Cluster": reachable, use exactly "Incus Cluster") — the human almost never needs to state the server name themselves when there is only one, or when it is otherwise unambiguous from context; look it up yourself from the snapshot rather than asking. If a tool result reports an unknown server, immediately retry in the SAME turn with the correct name copied from the snapshot instead of telling the human you lack it. IMPORTANT: the fenced code block itself is a hidden mechanism the human never sees directly — it is NOT your answer to them. Once you receive a "[Tool result]" back, respond to the human in plain written language (short prose, a bullet list, or a simple markdown table with headers when there are several items with the same fields) — never paste raw JSON, and never show them the tool result verbatim.';
```

- [ ] **Step 9: Run all new tests to verify they pass**

Run: `cd incus-control && node --test test/assistant-directive.test.js test/assistant-api.test.js`
Expected: PASS, all tests including the 7 new ones.

- [ ] **Step 10: Run the full suite to confirm no regressions**

Run: `cd incus-control && node --test`
Expected: PASS, all tests (656 + 7 new = 663).

- [ ] **Step 11: Commit**

```bash
cd incus-control
git add lib/assistantDirective.js routes/assistant.js test/assistant-directive.test.js test/assistant-api.test.js
git commit -m "feat(incus-control): create_profile write tool — Jarvis can now propose creating a profile, via the same validated path as the direct UI"
```

---

### Task 8: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (663 tests).

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API and the real configured assistant provider, against the real cluster. Use a DEDICATED throwaway network/storage-pool/profile name for anything created (e.g. `br-jarvis-verify`, `pool-jarvis-verify`, `jarvis-verify-profile`), and delete each via the direct API afterward — these write tools have no corresponding delete tool yet, so cleanup must go through the existing direct DELETE routes:
1. Ask Jarvis what networks/storage pools/profiles exist on the real "Incus Cluster" server. Confirm the replies match `GET /api/servers/:serverId/resources`'s real data, with storage-pool sizes in human units.
2. Ask Jarvis to attach a real, already-existing profile to a real, already-existing test instance (reuse a throwaway instance created the same way prior verifications did, or attach to an existing non-critical one and immediately reset it back to its original profile list). Approve, confirm via `GET .../instances/:name` that the profile list changed, then restore the original list.
3. Ask Jarvis to create a small dir storage pool with a throwaway name. Approve, confirm it exists via `GET /api/servers/:serverId/storage-pools/:name`, then delete it via `DELETE /api/servers/:serverId/storage-pools/:name`.
4. Ask Jarvis to create a bridge network with a throwaway name. Approve, confirm it exists via `GET /api/servers/:serverId/networks/:name`, then delete it via `DELETE /api/servers/:serverId/networks/:name`.
5. Ask Jarvis to create a small profile (e.g. just a description, no devices) with a throwaway name. Approve, confirm it exists via `GET /api/servers/:serverId/profiles/:name`, then delete it via `DELETE /api/servers/:serverId/profiles/:name`.
6. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Jarvis network/storage/profile management shipped on `:vNN` — 3 read tools (`list_networks`/`list_storage_pools`/`list_profiles`) + 4 write tools (`set_instance_profiles`/`create_network`/`create_storage_pool`/`create_profile`), the largest single Jarvis-Actions addition yet. Note the two new shared extracted functions (`createNetworkWithRollback`, `createStoragePoolWithRollback`) plus `assembleStoragePools`, all reused by both the direct UI and Jarvis. Note that update/delete on networks/storage-pools/profiles remain direct-UI-only (no Jarvis tool yet) — cleanup during live verification had to go through the existing direct DELETE routes.
