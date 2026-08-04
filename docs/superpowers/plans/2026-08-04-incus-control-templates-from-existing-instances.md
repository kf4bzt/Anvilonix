# Incus Control — Deployment Templates: Save From an Existing Instance — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user save a Deployment Template directly from an already-running container, VM, or OCI instance — not just from the New Instance form before launch — per the approved design spec.

**Architecture:** A new pure function, `lib/instanceToTemplateSpec.js`, derives a template `spec` from a raw Incus instance object. A new read-only route, `GET /api/servers/:serverId/instances/:name/template-spec`, exposes it. The instance drawer gets a "Save as template" button that fetches the derived spec and feeds it into the EXISTING save flow (prompt for name → `POST /api/templates`) already built for the New Instance dialog's own "Save as template" button — extracted into one small shared function so both entry points can't drift apart, mirroring exactly how `collectCreateFields()` was extracted in the original Deployment Templates work to keep the live submit handler and the save-as-template capture in sync.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-templates-from-existing-instances-design.md` — read it once before starting.
- **Verified live against this cluster's real instances, not assumed:** `config['volatile.base_image']` (the local image fingerprint) is present on every instance regardless of source — container, VM, or OCI. `expanded_devices`/`profiles`/`config` are all present on the raw object `client.getInstance(name)` returns (`GET /1.0/instances/{name}` — this is NOT a list endpoint, so it always returns the full instance shape; no `recursion` query param is needed or relevant here, unlike the list endpoint).
- A managed nic device has a `network` field directly (`dev.network`) — confirmed against `lib/nic.js`'s existing `instanceNics` function, which already reads `dev.network || dev.parent || ''`. An UNMANAGED nic (bridged to a host interface) has `nictype:'bridged'` + `parent` instead, and no `network` field — do not treat `parent` as a network name for template purposes; leave `network` unset in that case, matching the "best-effort, else rely on carried-over profiles" scope decision.
- `lib/instanceView.js`'s existing `instancePorts(inst)` returns `[{key, host, container, protocol}, ...]` — the `key` field must be dropped when building a template's `ports` array (templates use `{host, container, protocol}` only, matching what `collectPorts()`/`applyTemplate` already read/write elsewhere in this feature).
- `routes/instances.js` already imports `instancePorts` from `lib/instanceView.js` (used elsewhere in that file) — the NEW pure function lives in its own file (`lib/instanceToTemplateSpec.js`) and imports `instancePorts` itself; it does not reuse the route file's existing import.
- The existing `#c-save-template` click handler (`public/app.js`, New Instance dialog) currently builds `{ ...collectCreateFields(), start: $('#c-start').checked }` inline and does prompt→POST→toast→refresh in one place with no extracted function — this task's UI work factors that inline logic into a small shared function so the drawer's new button can reuse it with a different spec source, without duplicating the prompt/POST/toast/refresh sequence by hand.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/instanceToTemplateSpec.js` — pure derivation logic

**Files:**
- Create: `incus-control/lib/instanceToTemplateSpec.js`
- Test: `incus-control/test/instance-to-template-spec.test.js`

**Interfaces:**
- Consumes: `instancePorts` from `../lib/instanceView.js` (already exists — reused, not reimplemented).
- Produces: `instanceToTemplateSpec(inst) -> spec` where `inst` is the shape `client.getInstance(name)` returns (`{ type, config, profiles, expanded_devices, ... }`). Returns:
  - `type`: `inst.type` as-is.
  - `imageFingerprint`: `inst.config?.['volatile.base_image']` — omitted from the returned object entirely if absent (not set to `''` or `null` — an absent key, matching how `applyTemplate`'s existing local-image branch checks `if (spec.imageFingerprint)` truthiness).
  - `cpu`: `inst.config?.['limits.cpu']` — omitted if absent.
  - `memory`: `inst.config?.['limits.memory']` — omitted if absent.
  - `profiles`: `Array.isArray(inst.profiles) ? inst.profiles : []` — always an array (possibly empty), never omitted.
  - `network`: the `.network` value of the first entry in `Object.values(inst.expanded_devices || {})` that has `type === 'nic'` AND a truthy `.network` field — omitted if no such device exists (do not fall back to `.parent`).
  - `ports`: `instancePorts(inst).map(({ host, container, protocol }) => ({ host, container, protocol }))` — always an array (possibly empty; `key` dropped).
  - `start`: always `true`.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/instance-to-template-spec.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';

test('derives imageFingerprint/type/cpu/memory/profiles from a container instance', () => {
  const inst = {
    type: 'container',
    config: { 'volatile.base_image': 'abc123', 'limits.cpu': '2', 'limits.memory': '2GiB' },
    profiles: ['default', 'web'],
    expanded_devices: {},
  };
  assert.deepEqual(instanceToTemplateSpec(inst), {
    type: 'container', imageFingerprint: 'abc123', cpu: '2', memory: '2GiB', profiles: ['default', 'web'], ports: [], start: true,
  });
});

test('omits imageFingerprint/cpu/memory when absent; profiles/ports default to empty arrays', () => {
  const inst = { type: 'virtual-machine', config: {}, profiles: [], expanded_devices: {} };
  const spec = instanceToTemplateSpec(inst);
  assert.equal('imageFingerprint' in spec, false);
  assert.equal('cpu' in spec, false);
  assert.equal('memory' in spec, false);
  assert.deepEqual(spec.profiles, []);
  assert.deepEqual(spec.ports, []);
  assert.equal(spec.type, 'virtual-machine');
  assert.equal(spec.start, true);
});

test('network is set from the first managed nic device; unmanaged (bridged/parent) devices do not count', () => {
  const unmanaged = { type: 'container', config: {}, profiles: [], expanded_devices: { eth0: { type: 'nic', nictype: 'bridged', parent: 'br0' } } };
  assert.equal('network' in instanceToTemplateSpec(unmanaged), false);

  const managed = { type: 'container', config: {}, profiles: [], expanded_devices: { eth0: { type: 'nic', network: 'my-managed-net' } } };
  assert.equal(instanceToTemplateSpec(managed).network, 'my-managed-net');
});

test('ports are derived via instancePorts and the key field is dropped', () => {
  const inst = {
    type: 'container', config: {}, profiles: [],
    expanded_devices: { 'port-tcp-3001': { type: 'proxy', listen: 'tcp:0.0.0.0:3001', connect: 'tcp:127.0.0.1:3001' } },
  };
  assert.deepEqual(instanceToTemplateSpec(inst).ports, [{ host: '3001', container: '3001', protocol: 'tcp' }]);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/instance-to-template-spec.test.js`
Expected: FAIL — `../lib/instanceToTemplateSpec.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/instanceToTemplateSpec.js
// Pure: derive a Deployment Template spec from a raw Incus instance object
// (the shape client.getInstance(name) returns). No I/O.
import { instancePorts } from './instanceView.js';

export function instanceToTemplateSpec(inst) {
  const config = (inst && inst.config) || {};
  const devices = (inst && inst.expanded_devices) || {};
  const spec = {
    type: inst.type || '',
    profiles: Array.isArray(inst.profiles) ? inst.profiles : [],
    ports: instancePorts(inst).map(({ host, container, protocol }) => ({ host, container, protocol })),
    start: true,
  };
  if (config['volatile.base_image']) spec.imageFingerprint = config['volatile.base_image'];
  if (config['limits.cpu']) spec.cpu = config['limits.cpu'];
  if (config['limits.memory']) spec.memory = config['limits.memory'];
  const nic = Object.values(devices).find((d) => d && d.type === 'nic' && d.network);
  if (nic) spec.network = nic.network;
  return spec;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/instance-to-template-spec.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/instanceToTemplateSpec.js incus-control/test/instance-to-template-spec.test.js
git commit -m "feat(incus-control): pure logic to derive a template spec from an existing instance"
```

---

### Task 2: `GET /api/servers/:serverId/instances/:name/template-spec` route

**Files:**
- Modify: `incus-control/routes/instances.js` (add the import + the new route, alongside the existing `check-updates` route)
- Test: `incus-control/test/instances-api.test.js` (append)

**Interfaces:**
- Consumes: `instanceToTemplateSpec` from `../lib/instanceToTemplateSpec.js` (Task 1); the existing `clientFor(req, res)` helper and `operator` role constant already defined in this file.
- Produces: `GET /api/servers/:serverId/instances/:name/template-spec` — `operator` role (matching every other instance-scoped action route in this file, e.g. the existing `check-updates` route). Handler: `const c = await clientFor(req, res); if (!c) return;` then `const inst = await c.getInstance(req.params.name);` then `res.json(instanceToTemplateSpec(inst));`. No status check on `inst.status` is needed (unlike `check-updates`, which requires `Running` — deriving a template spec works for a stopped instance too, since it's reading persisted config, not executing anything inside the guest).

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/instances-api.test.js` (read the file first to match its existing `makeApp`/`loggedInAgent` fake-client style exactly):

```js
test('GET .../template-spec derives a template spec from the raw instance (works for a stopped instance too)', async () => {
  const factory = async () => ({
    getInstance: async (n) => ({
      name: n, type: 'container', status: 'Stopped',
      config: { 'volatile.base_image': 'fp123', 'limits.cpu': '1' },
      profiles: ['default'],
      expanded_devices: { 'port-tcp-80': { type: 'proxy', listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' } },
    }),
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/web/template-spec`);
  assert.equal(res.status, 200);
  assert.equal(res.body.imageFingerprint, 'fp123');
  assert.equal(res.body.cpu, '1');
  assert.deepEqual(res.body.profiles, ['default']);
  assert.deepEqual(res.body.ports, [{ host: '80', container: '80', protocol: 'tcp' }]);
});

test('GET .../template-spec is operator-role (viewer forbidden)', async () => {
  const factory = async () => ({ getInstance: async (n) => ({ name: n, type: 'container', config: {}, profiles: [], expanded_devices: {} }) });
  const { app } = await makeApp({ clientFactory: factory, users: [{ username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${srv.body.id}/instances/web/template-spec`);
  assert.equal(res.status, 403);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — 404s (route doesn't exist yet).

- [ ] **Step 3: Implement**

In `incus-control/routes/instances.js`, add the import alongside the existing ones:

```js
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';
```

Add the route, near the existing `check-updates` route:

```js
  router.get('/api/servers/:serverId/instances/:name/template-spec', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json(instanceToTemplateSpec(inst));
  }));
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: PASS (all tests, including the 2 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/instances.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): GET .../template-spec route to derive a template spec from an existing instance"
```

---

### Task 3: Instance drawer "Save as template" button

**Files:**
- Modify: `incus-control/public/index.html` (a `#drawer-save-template` button near `#drawer-console`)
- Modify: `incus-control/public/app.js` (extract a shared `saveAsTemplate(spec)` function from the existing `#c-save-template` handler; add the new drawer button's click handler)
- Test: `incus-control/test/deployment-templates-ui.test.js` (append)

**Interfaces:**
- A new `async function saveAsTemplate(spec)` in `public/app.js`, extracted from the body of the EXISTING `#c-save-template` click handler (`public/app.js`, currently: `prompt('Template name:')` → early-return on empty → `POST /api/templates` with `{ name, spec }` → `toast(...)` on success → `refreshCreateTemplateOptions()` → `toast(err.message, 'error')` on failure). The existing `#c-save-template` handler is changed to build its spec (`{ ...collectCreateFields(), start: $('#c-start').checked }`, unchanged) and then call `saveAsTemplate(spec)` instead of inlining the prompt/POST/toast/refresh sequence.
- The new `#drawer-save-template` button's click handler: reads `selectedInstance`/`currentServer` (the drawer's existing state, already used elsewhere in this file, e.g. by the Update Awareness "Check now" button), fetches `GET /api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/template-spec`, and on success calls `saveAsTemplate(spec)` with the fetched spec. On fetch failure, `toast(e.message, 'error')` (matching the existing error-handling convention already used by sibling drawer buttons).
- `<button id="drawer-save-template" class="ghost" type="button">Save as template</button>` added to `public/index.html`, near `#drawer-console` in the drawer's action-button row.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/deployment-templates-ui.test.js`:

```js
test('instance drawer has a Save-as-template button that derives a spec from the running instance', () => {
  assert.match(html, /id="drawer-save-template"/);
  assert.match(js, /template-spec/);
  assert.match(js, /async function saveAsTemplate/);
});

test('the New Instance dialog\'s own Save-as-template handler reuses saveAsTemplate, not a separate inline flow', () => {
  assert.match(js, /saveAsTemplate\(spec\)/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/deployment-templates-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Implement**

Read the current `#c-save-template` click handler and the instance drawer's action-button area (`#drawer-console` and its surrounding markup) in full first, to confirm they match this plan's description before editing.

In `public/app.js`, extract `saveAsTemplate(spec)`:

```js
async function saveAsTemplate(spec) {
  const name = prompt('Template name:');
  if (!name || !name.trim()) return;
  try {
    await api('POST', '/api/templates', { name: name.trim(), spec });
    toast(`Template "${name.trim()}" saved.`, 'success');
    await refreshCreateTemplateOptions();
  } catch (err) { toast(err.message, 'error'); }
}
```

Change the existing `#c-save-template` handler to:

```js
$('#c-save-template').addEventListener('click', async () => {
  const spec = { ...collectCreateFields(), start: $('#c-start').checked };
  await saveAsTemplate(spec);
});
```

Add the drawer button's handler:

```js
$('#drawer-save-template')?.addEventListener('click', async () => {
  if (!selectedInstance || !currentServer) return;
  try {
    const spec = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/template-spec`);
    await saveAsTemplate(spec);
  } catch (e) { toast(e.message, 'error'); }
});
```

In `public/index.html`, add `<button id="drawer-save-template" class="ghost" type="button">Save as template</button>` near `#drawer-console`.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/deployment-templates-ui.test.js`
Expected: valid syntax; PASS (all tests, including the 2 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail — confirm the ORIGINAL `#c-save-template` tests from the earlier Deployment Templates work still pass unmodified (this task refactors that handler's body but must not change its observable behavior: same prompt, same spec shape sent, same toast/refresh sequence).

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/deployment-templates-ui.test.js
git commit -m "feat(incus-control): Save-as-template button in the instance drawer"
```

---

### Task 4: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v61` as of the original Deployment Templates work), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (never the user's own credentials) through the real HTTP API: `GET /api/servers/:id/instances/:name/template-spec` against a real running instance on this cluster (e.g. `uptimekuma-lab`, which is known from this plan's own research to have a real port-forward device — confirm the derived spec's `ports` array reflects it, and `imageFingerprint` is populated from its real `volatile.base_image`). If feasible, also open the panel in a browser (hard-reload first) and manually exercise: open an instance's drawer → Save as template → confirm it appears in Manage Templates → New Instance → Load that template → confirm fields pre-fill.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: templates-from-existing-instances shipped on `:vNN`, closing out this Deployment Templates extension.
