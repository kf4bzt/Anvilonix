# Incus Control — Deployment Templates — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user save the New Instance form as a named, reusable template and load one back into the form on a later launch, per the approved design spec.

**Architecture:** A new global (not per-server) CRUD resource, `lib/templateStore.js` + `data/templates.json`, mirroring the existing `lib/serverStore.js` list/get/add/update/remove pattern exactly. A new `routes/templates.js` mirrors the existing `routes/servers.js` validate/strip/CRUD pattern, gated `operator` role throughout (not the `admin` role `servers` routes use — templates are convenience presets, not infrastructure config). All UI work is scoped to the existing New Instance dialog (`#create-dialog` in `public/index.html`) plus one new lightweight "Manage templates" list dialog — no new nav item, no new center.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-04-incus-control-deployment-templates-design.md` — read it once before starting.
- **The template's `spec` shape is exactly the `body` object the existing `#create-form` submit handler already builds** (`public/app.js`, currently at/near line 3624 — confirm the exact current line by searching, since line numbers drift as the file grows). Confirmed fields as of this plan's writing: `name` (per-launch only, NEVER part of a template's saved spec), `type`, `cpu`, `memory`, `disk`, `target`, and EITHER (`imageFingerprint` + `type`) for a local-image launch, OR (`image` + `imageServer` + `type`) for a remote-alias launch, OR (`protocol:'oci'` + `image` + `imageServer` + `type` + `ports`) for an OCI launch — plus `profiles` (array) and `network` (string) collected separately, plus `start` (boolean, sent at POST time via `{...body, start: $('#c-start').checked}`). **There is no `pool` field in the current create form** — do not add one; storage pool selection happens only through profile assignment, an already-established fact from this app's resource-forms work. Templates must capture `target` too (cluster-member placement), treated with the SAME best-effort existence-check as `profiles`/`network` on apply (a target member name is just as server-specific as a profile or network name).
- `portRow()` (`public/app.js`) creates an EMPTY port-row DOM element with `.port-host`/`.port-container`/`.port-proto` child inputs — to restore ports from a template, call `portRow()` then set those 3 child inputs' `.value` directly, then append to `#c-ports`. `collectPorts()`'s existing return shape is `{ host, container, protocol }` per row — a restored template's `ports` array uses this exact same shape (it's the same array round-tripped).
- `populateCreateOptions()` (`public/app.js`) is what fills `#c-profiles` (checkboxes), `#c-network` (select options), and `#c-target`/`#c-target-row` (select options + visibility) for the CURRENTLY selected server — it's called (fire-and-forget, not awaited) from the existing `#new-instance` click handler, right before `$('#create-dialog').showModal()`. Template application logic must read the CURRENT DOM state of these three elements at the moment the user picks a template from the new dropdown (which happens after the dialog is already open and, in practice, after `populateCreateOptions()` has resolved) — this matches the same trust/timing level the existing code already relies on; no new synchronization is required.
- Route gating: **all** `/api/templates*` routes (GET/POST/PUT/DELETE) use `operator` role — unlike `routes/servers.js`'s GET (which has no role gate) and POST/PUT/DELETE (which use `admin`). Templates provide no value to a `viewer` role (who cannot see the `.op-only`-gated New Instance button at all), so there's no reason to expose GET more broadly.
- `createApp`'s existing `serversPath` param (threaded into `createServerStore`) is the pattern to mirror for a new `templatesPath` param — and `test/_agent.js` needs a matching auto-generated `templatesPath` local, mirroring exactly how it already handles `serversPath` and (from the Update Awareness epic) `alertDataPath`/`updatesDataPath`.
- Deploy pattern: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/templateStore.js` — CRUD store

**Files:**
- Create: `incus-control/lib/templateStore.js`
- Test: `incus-control/test/templateStore.test.js`

**Interfaces:**
- Produces: `createTemplateStore(path) -> { list, get, add, update, remove }`, structurally identical to `createServerStore` (`incus-control/lib/serverStore.js`) — `list()` returns the full array (empty on ENOENT); `get(id)` finds by id; `add({ name, spec, createdBy })` generates a `randomUUID()` id, trims `name`, stores `spec` as-is (an opaque object — this store does NOT validate or interpret `spec`'s internal shape, that's the UI's concern per the design spec), sets `createdAt`; `update(id, patch)` allows patching `name` and/or `spec` (trim `name` if patched, replace `spec` wholesale if patched — no deep merge); `remove(id)` returns `true`/`false`. Same atomic tmp-file+rename write pattern.

- [ ] **Step 1: Write the failing test**

```js
// incus-control/test/templateStore.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTemplateStore } from '../lib/templateStore.js';

test('add/list/get/update/remove round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tpl-'));
  const store = createTemplateStore(join(dir, 'templates.json'));
  assert.deepEqual(await store.list(), []);
  const spec = { type: 'container', image: 'debian/12', cpu: '2', profiles: ['default'] };
  const t = await store.add({ name: 'standard-web', spec, createdBy: 'admin' });
  assert.ok(t.id);
  assert.equal(t.name, 'standard-web');
  assert.deepEqual(t.spec, spec);
  assert.equal((await store.get(t.id)).name, 'standard-web');
  await store.update(t.id, { name: 'renamed-web' });
  assert.equal((await store.get(t.id)).name, 'renamed-web');
  const newSpec = { type: 'virtual-machine', image: 'ubuntu/noble' };
  await store.update(t.id, { spec: newSpec });
  assert.deepEqual((await store.get(t.id)).spec, newSpec);
  assert.equal(await store.remove(t.id), true);
  assert.equal(await store.remove(t.id), false); // already gone
  assert.deepEqual(await store.list(), []);
});

test('name is trimmed on add and on update', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tpl-'));
  const store = createTemplateStore(join(dir, 'templates.json'));
  const t = await store.add({ name: '  padded  ', spec: {}, createdBy: 'admin' });
  assert.equal(t.name, 'padded');
  await store.update(t.id, { name: '  also padded  ' });
  assert.equal((await store.get(t.id)).name, 'also padded');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/templateStore.test.js`
Expected: FAIL — `../lib/templateStore.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/templateStore.js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createTemplateStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(list) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.tmp';
    await writeFile(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
    await rename(tmp, path);
  }
  return {
    list: read,
    async get(id) { return (await read()).find((x) => x.id === id); },
    async add({ name, spec, createdBy }) {
      const list = await read();
      const entry = { id: randomUUID(), name: String(name).trim(), spec: spec || {},
        createdBy: createdBy || null, createdAt: new Date().toISOString() };
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const t = list.find((x) => x.id === id);
      if (!t) return undefined;
      if ('name' in patch) t.name = String(patch.name).trim();
      if ('spec' in patch) t.spec = patch.spec || {};
      await write(list);
      return t;
    },
    async remove(id) {
      const list = await read();
      const i = list.findIndex((x) => x.id === id);
      if (i === -1) return false;
      list.splice(i, 1);
      await write(list);
      return true;
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/templateStore.test.js`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/templateStore.js incus-control/test/templateStore.test.js
git commit -m "feat(incus-control): templateStore CRUD for deployment templates"
```

---

### Task 2: `routes/templates.js` + `server.js`/`test/_agent.js` wiring

**Files:**
- Create: `incus-control/routes/templates.js`
- Modify: `incus-control/server.js` (imports; `createApp` signature gains `templatesPath`; store construction; route registration)
- Modify: `incus-control/test/_agent.js` (auto-generated `templatesPath` local, mirroring the existing `serversPath`/`alertDataPath`/`updatesDataPath` locals)
- Test: `incus-control/test/templates-api.test.js`

**Interfaces:**
- Produces: `templateRoutes({ getTemplateStore }) -> Router` with `GET/POST/PUT/DELETE /api/templates[/:id]`, ALL gated `operator` role (`requireRole('operator')`, imported from `../auth/auth.js` exactly as `routes/servers.js` imports `requireRole` — but note `servers.js` uses `admin` for mutations and no gate for GET; this file uses `operator` for all four, per the Global Constraints). `POST` validates `name` (required, non-empty after trim) and `spec` (required, must be a plain object — reject `null`/array/non-object, but do NOT validate `spec`'s internal fields). `PUT` validates the same fields only if present in the patch body (mirroring `routes/servers.js`'s `validatePatch` pattern). Both return `400 { error: '...' }` on validation failure, matching `routes/servers.js`'s exact response shape.
- `createApp({ ..., templatesPath })` — one new injectable param, defaulting to `join(__dirname, 'data', 'templates.json')` inside `createApp`, mirroring exactly how `serversPath` already works there.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/templates-api.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('operator can create/list/update/delete templates; viewer forbidden; validation enforced', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  const val = await loggedInAgent(app, 'pw', 'val');

  assert.equal((await val.get('/api/templates')).status, 403);
  assert.equal((await op.get('/api/templates')).status, 200);
  assert.deepEqual((await op.get('/api/templates')).body, []);

  const bad = await op.post('/api/templates').send({ spec: { image: 'debian/12' } }); // missing name
  assert.equal(bad.status, 400);
  const bad2 = await op.post('/api/templates').send({ name: 'x', spec: 'not-an-object' });
  assert.equal(bad2.status, 400);

  const created = await op.post('/api/templates').send({ name: 'standard-web', spec: { type: 'container', image: 'debian/12', profiles: ['default'] } });
  assert.equal(created.status, 201);
  assert.ok(created.body.id);
  assert.equal(created.body.name, 'standard-web');

  assert.equal((await val.post('/api/templates').send({ name: 'x', spec: {} })).status, 403);

  const updated = await op.put(`/api/templates/${created.body.id}`).send({ name: 'renamed' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.name, 'renamed');

  const missing = await op.put('/api/templates/does-not-exist').send({ name: 'x' });
  assert.equal(missing.status, 404);

  assert.equal((await op.delete(`/api/templates/${created.body.id}`)).status, 200);
  assert.equal((await op.delete(`/api/templates/${created.body.id}`)).status, 404);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/templates-api.test.js`
Expected: FAIL — 404s (route doesn't exist; `_agent.js` doesn't wire `templatesPath` yet).

- [ ] **Step 3: Implement**

Create `incus-control/routes/templates.js`, mirroring `incus-control/routes/servers.js`'s structure closely:

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

function validate({ name, spec }) {
  if (!name || !String(name).trim()) return 'name required';
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'spec must be an object';
  return null;
}
function validatePatch(body) {
  if ('name' in body && !String(body.name).trim()) return 'name required';
  if ('spec' in body && (!body.spec || typeof body.spec !== 'object' || Array.isArray(body.spec))) return 'spec must be an object';
  return null;
}

export function templateRoutes({ getTemplateStore }) {
  const router = Router();
  const operator = requireRole('operator');

  router.get('/api/templates', operator, asyncHandler(async (_req, res) => {
    res.json(await getTemplateStore().list());
  }));

  router.post('/api/templates', operator, asyncHandler(async (req, res) => {
    const err = validate(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const t = await getTemplateStore().add({ ...req.body, createdBy: req.session.username });
    res.status(201).json(t);
  }));

  router.put('/api/templates/:id', operator, asyncHandler(async (req, res) => {
    const err = validatePatch(req.body || {});
    if (err) return res.status(400).json({ error: err });
    const t = await getTemplateStore().update(req.params.id, req.body || {});
    if (!t) return res.status(404).json({ error: 'not found' });
    res.json(t);
  }));

  router.delete('/api/templates/:id', operator, asyncHandler(async (req, res) => {
    const ok = await getTemplateStore().remove(req.params.id);
    if (!ok) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  }));

  return router;
}
```

In `incus-control/server.js`:

1. Add imports near the existing `serverRoutes`/`createServerStore` imports:

```js
import { templateRoutes } from './routes/templates.js';
import { createTemplateStore } from './lib/templateStore.js';
```

2. Extend `createApp`'s destructured signature to add `templatesPath` (alongside the existing `serversPath`).
3. Construct the store near the existing `serverStore` construction:

```js
  const templateStore = createTemplateStore(templatesPath || join(__dirname, 'data', 'templates.json'));
  const getTemplateStore = () => templateStore;
```

4. Register the route alongside `app.use(serverRoutes({ getServerStore }));`:

```js
  app.use(templateRoutes({ getTemplateStore }));
```

In `incus-control/test/_agent.js`, add a `templatesPath` local (mirroring the existing `serversPath`/`alertDataPath`/`updatesDataPath` locals) and pass it into the `createApp({...})` call there.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/templates-api.test.js`
Expected: PASS (1 test with multiple assertions)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/templates.js incus-control/server.js incus-control/test/_agent.js incus-control/test/templates-api.test.js
git commit -m "feat(incus-control): GET/POST/PUT/DELETE /api/templates route (operator role)"
```

---

### Task 3: "Load from template" — New Instance dialog dropdown + best-effort apply logic

**Files:**
- Modify: `incus-control/public/index.html` (one new `<select id="c-template">` in the create-dialog header area)
- Modify: `incus-control/public/app.js` (populate the dropdown when the dialog opens; add a `change` handler that applies a template's `spec` to the form)
- Test: `incus-control/test/deployment-templates-ui.test.js`

**Interfaces:**
- Produces: a `<label>Load from template <select id="c-template"><option value="">— none —</option>...</select></label>` inserted into `#create-dialog`, right after the dialog's head/title block and before the `Name` field (read the current dialog markup first — insert it in whatever position reads naturally as "the first thing you'd want to do before filling in details", likely right after `.create-dialog-head`).
- A new function `async function applyTemplate(spec)` in `public/app.js` that sets every create-form field from `spec`, following the priority/branching the EXISTING submit handler uses in reverse (read that handler first — this task's logic is its mirror image: reconstructing form state from a saved `body`-shaped object instead of building a `body` from form state):
  - If `spec.imageFingerprint` is set: `selectedImage = { kind: 'local', fingerprint: spec.imageFingerprint, type: spec.type }`; set `$('#create-image-summary').textContent` to a fallback string noting the image comes from the template (e.g. `` `Image from template (local fingerprint ${spec.imageFingerprint.slice(0, 12)}…)` `` ) since the full local-image metadata isn't stored in the template; set `$('#c-type').value = spec.type`.
  - Else if `spec.protocol === 'oci'`: `selectedImage = null`; `$('#c-source').value = 'oci'`; `$('#c-image').value = spec.image || ''`; `$('#c-registry').value = spec.imageServer || ''`; `$('#c-type').value = 'container'`; clear `#c-ports` (`$('#c-ports').replaceChildren()`) and, for each entry in `spec.ports || []`, create a row via the existing `portRow()` function, set `.port-host`/`.port-container`/`.port-proto` child input values from `{host, container, protocol}`, and append it to `#c-ports`.
  - Else (remote alias / plain image path): `selectedImage = null`; `$('#c-source').value = 'linux'`; `$('#c-image').value = spec.image || ''`; `$('#c-type').value = spec.type || 'container'`.
  - Always, regardless of branch: `$('#c-cpu').value = spec.cpu || ''`; `$('#c-mem').value = spec.memory || ''`; `$('#c-disk').value = spec.disk || ''`; `$('#c-start').checked = spec.start !== false`.
  - Call the existing `applySourceMode()` then `updateCreateReview()` (both already exist in `public/app.js`) to refresh the dialog's derived UI (registry/ports visibility, the Review summary panel) for the newly-set values.
  - **Best-effort profiles:** for each `<input type="checkbox">` currently inside `#c-profiles`, set `.checked = (spec.profiles || []).includes(checkbox.value)`. A profile name in `spec.profiles` that isn't present as a checkbox for the current server is simply never checked — no error, no warning.
  - **Best-effort network:** if `spec.network` is truthy AND matches the `.value` of some `<option>` currently inside `#c-network`, set `$('#c-network').value = spec.network`; otherwise leave `#c-network` at its current (default) selection.
  - **Best-effort target:** if `#c-target-row` is not `.hidden` (i.e. the current server is clustered) AND `spec.target` matches the `.value` of some `<option>` currently inside `#c-target`, set `$('#c-target').value = spec.target`; otherwise leave it at its current (default, "auto") selection.
- The `#new-instance` click handler (existing) gains one addition: after `populateCreateOptions()` is called, also fetch `GET /api/templates` and populate `#c-template`'s options (value=`id`, text=`name`), plus a leading blank `— none —` option. On fetch failure, leave `#c-template` with just the blank option (degrade silently, matching the design spec's stated error handling — do not block the rest of the dialog).
- A `change` listener on `#c-template`: if the selected value is empty, do nothing (leave the form as the user had it — picking "— none —" is a no-op, not a reset). Otherwise, find the matching template object (from the list already fetched into a module-level variable when the dropdown was populated — e.g. `let createTemplates = [];`) and call `applyTemplate(found.spec)`.

- [ ] **Step 1: Write the failing test**

```js
// incus-control/test/deployment-templates-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('New Instance dialog has a Load-from-template dropdown', () => {
  assert.match(html, /id="c-template"/);
  assert.match(js, /async function applyTemplate/);
  assert.match(js, /\/api\/templates/);
});

test('applyTemplate applies profiles/network/target best-effort (existence-checked against the live DOM), not unconditionally', () => {
  assert.match(js, /\.includes\(checkbox\.value\)|profiles \|\| \[\]\)\.includes/);
  assert.match(js, /c-network.*option|querySelectorAll\('#c-network option'\)/s);
});

test('applyTemplate restores ports via the existing portRow() builder, not a new port-rendering path', () => {
  assert.match(js, /portRow\(\)/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/deployment-templates-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Implement**

Read the current `#new-instance` click handler, `#create-form` submit handler, `portRow()`, `collectPorts()`, `applySourceMode()`, `updateCreateReview()`, and `populateCreateOptions()` in `public/app.js` in full first (their exact current bodies, not assumed from this plan's Global Constraints section, since the file has grown across many prior features on this branch history) to place the new code correctly and match existing style precisely.

Add the dropdown to `incus-control/public/index.html`, inside `#create-dialog`, after the `.create-dialog-head` block and before the `Name` label:

```html
<label>Load from template <select id="c-template"><option value="">— none —</option></select></label>
```

In `incus-control/public/app.js`, implement `applyTemplate(spec)` and the dropdown population/change-handling per the Interfaces section above, following this codebase's established conventions (module-level `let` for the fetched template list, matching how `resourcesData`/`imageFreshnessCache`/similar module-level caches are already declared elsewhere in this file).

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/deployment-templates-ui.test.js`
Expected: valid syntax; PASS (3 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/deployment-templates-ui.test.js
git commit -m "feat(incus-control): Load-from-template dropdown on the New Instance dialog"
```

---

### Task 4: "Save as template" button + "Manage templates" dialog

**Files:**
- Modify: `incus-control/public/index.html` (a "Save as template" button in `#create-dialog`'s `<menu>`; a new lightweight `#templates-dialog` for list/rename/delete)
- Modify: `incus-control/public/app.js` (the save-as-template click handler; the manage-templates dialog's open/render/rename/delete logic)
- Test: `incus-control/test/deployment-templates-ui.test.js` (append)

**Interfaces:**
- A `<button type="button" id="c-save-template" class="ghost">Save as template</button>` inside `#create-dialog`'s `<menu>`, alongside the existing `#c-cancel`/`#c-submit` buttons.
- Its click handler: build the SAME `body`-shaped object the existing submit handler builds (do not duplicate that logic by hand — read the submit handler and reuse its exact field-collection expressions, or factor the shared parts into one function both the submit handler and this new handler call, whichever keeps the two forms of the same field-collection logic from silently drifting apart over time — use your judgment on the cleanest way to avoid duplicating that logic, given you'll have just read the submit handler in Task 3), OMITTING `name` (never part of a template's `spec`) and OMITTING `start` from the same object shape used for POST (`start` is stored inside `spec.start`, per the Global Constraints' confirmed field list — i.e., the saved `spec` DOES include `start`, matching what Task 3's `applyTemplate` already expects to read back). Prompt for a name via `prompt('Template name:')` (matching this codebase's existing use of the browser's native `prompt()`/`confirm()` for simple one-field inputs elsewhere — check for an existing precedent in this file before adding a new dialog just for this one text field; if a `prompt()`-based pattern already exists nearby, use it for consistency rather than building a new modal for a single text input). On a non-empty name, `POST /api/templates`, then show a brief success indicator (reuse whatever toast/notification mechanism this codebase already uses elsewhere for similar confirmations — do not invent a new one).
- A new `#templates-dialog`: a simple list (name, created-by, created-at) with per-row **Rename** and **Delete** actions (mirroring the Resources dialog's `#resources-table` list+action-button structure — read that dialog's markup and its `renderResources`-equivalent JS pattern first, and follow it), reachable via a small `<button type="button" id="manage-templates" class="ghost">Manage templates</button>` placed near the new `#c-template` dropdown from Task 3. **Rename** uses the same `prompt()` pattern as "Save as template" to collect a new name, then `PUT /api/templates/:id`. **Delete** uses `confirm()` (matching the existing delete-confirmation pattern used elsewhere in this app, e.g. `#remove-server`'s click handler), then `DELETE /api/templates/:id`. After either action, re-render the list AND (if the New Instance dialog's `#c-template` dropdown is currently populated) refresh it too, so a rename/delete is immediately reflected without requiring the user to reopen the New Instance dialog.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/deployment-templates-ui.test.js`:

```js
test('Save-as-template button exists and posts the current form as a template spec', () => {
  assert.match(html, /id="c-save-template"/);
  assert.match(js, /\/api\/templates.*POST|POST.*\/api\/templates/);
});

test('Manage-templates dialog exists with rename/delete actions', () => {
  assert.match(html, /id="templates-dialog"/);
  assert.match(html, /id="manage-templates"/);
  assert.match(js, /PUT.*\/api\/templates\/|api\('PUT', `\/api\/templates/);
  assert.match(js, /DELETE.*\/api\/templates\/|api\('DELETE', `\/api\/templates/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/deployment-templates-ui.test.js`
Expected: FAIL — none of this exists yet.

- [ ] **Step 3: Implement**

Read the Resources dialog (`#resources-dialog` in `public/index.html`, and its rendering/edit/delete JS in `public/app.js`) and any existing `prompt()`/`confirm()`-based single-field-input precedent in this file first, to match established conventions precisely (rather than inventing a new interaction style for a feature this small).

Add `#c-save-template` to `#create-dialog`'s `<menu>` and `#manage-templates` near the new `#c-template` dropdown, in `public/index.html`.

Add a new `#templates-dialog` (list + Rename + Delete per row + Close), in `public/index.html`, following the Resources dialog's structural pattern.

Implement the corresponding handlers in `public/app.js`, per the Interfaces section above.

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/deployment-templates-ui.test.js`
Expected: valid syntax; PASS (all tests, including the 2 new ones)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/deployment-templates-ui.test.js
git commit -m "feat(incus-control): Save-as-template button + Manage-templates dialog"
```

---

### Task 5: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build `incus-control:vNN` (next number after whatever is currently live — `:v60` as of the Update Awareness epic), push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (never the user's own credentials — matches this project's established verification practice), through the real HTTP API (not raw Incus calls): create a template via `POST /api/templates`, confirm it appears via `GET /api/templates`, confirm a `PUT` rename and a `DELETE` both work end-to-end. If feasible, also open the panel in a browser (hard-reload first) and manually exercise: New Instance → pick a template from the dropdown → confirm fields pre-fill → Save as template on a fresh form → Manage templates → rename → delete.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Deployment Templates shipped on `:vNN`. Note this closes out another Milestone 4 sub-project; the last remaining Milestone 4 item is automation run history.
