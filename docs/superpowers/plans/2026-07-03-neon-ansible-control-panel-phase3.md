# Neon Ansible Control Panel — Phase 3 (Inventory Editor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an in-app inventory editor — view/edit the INI inventory (groups → hosts with per-host vars) from the neon UI, and feed the group/host names into the Adhoc host-pattern field — while round-tripping real inventories (comments and `:vars`/`:children` sections) without data loss.

**Architecture:** A pure, line-preserving INI parser/serializer (`lib/inventory.js`) turns the inventory file into an ordered `sections` model where host lines are structured and everything else (comments, blank lines, `[group:vars]`/`[group:children]` blocks) rides along as opaque `raw`/`comment` entries. A thin route pair (`routes/inventory.js`) reads/parses and serializes/writes `config.inventoryPath`. The frontend gains an **Inventory** tab (groups list + editable hosts table) and upgrades the Adhoc host field to an autocomplete `<input>`+`<datalist>` populated from the inventory.

**Tech Stack:** Node.js 24 (ESM), Express 4. No new dependencies. Tests: `node:test` + `supertest`.

## Global Constraints

- **App root:** `ansible-incus/` (all paths relative to it). ES modules.
- **No new dependencies; no build step** (frontend is plain JS + native `<datalist>`).
- **Lossless round-trip:** `serializeInventory(parseInventory(text))` reproduces the input (comments, blank lines, and `[group:vars]`/`[group:children]` blocks preserved) for inventories using single-space separators and a trailing newline. Host lines are normalized to single-space `key=value` form.
- **Auth:** the new `/api/inventory` routes sit behind the existing `app.use('/api', requireAuth)`; wrap handlers with `asyncHandler` (terminal error middleware already exists).
- **Path safety:** `config.inventoryPath` is a server-side admin setting (not per-request user input), so no traversal guard is needed; still, `PUT` must `mkdir -p` the parent dir before writing.
- **Reuse existing:** `getConfig` accessor, `requireAuth`, `asyncHandler`, and the frontend helpers `$`, `api`, `esc`, plus the existing nav-switching wiring (any `.nav a[data-view=…]` + matching `.view#id` works automatically).
- **Commits:** Conventional Commit prefixes; imperative subject; end body with `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`. `git add` only the task's files (never `git add -A`).

## Data Model (produced by Task 1, consumed by Tasks 2–3)

```
InventoryModel = { sections: Section[] }
Section =
  | { type: 'raw',   lines: string[] }                     // top-level comments/blank lines (preamble/between groups)
  | { type: 'group', name: string, entries: Entry[] }      // an [group] (or [group:vars]/[group:children]) block
Entry =
  | { type: 'host',    name: string, vars: { [k]: string } } // a host line inside a plain [group]
  | { type: 'comment', text: string }                        // a raw line inside a group (comment/blank/unparsed)
```

Groups whose `name` contains `:` (e.g. `webservers:vars`) keep ALL their lines as `comment` entries (never host-parsed) so they serialize back verbatim; the editor UI shows only plain groups (no `:`).

## File Structure

```
ansible-incus/
  lib/inventory.js         # parseInventory / serializeInventory / inventoryNames (Task 1)
  routes/inventory.js      # GET/PUT /api/inventory (Task 2)
  server.js                # mount inventoryRoutes (Task 2)
  public/index.html        # Inventory tab/view + adhoc datalist (Task 3)
  public/app.js            # inventory editor + datalist population (Task 3)
  public/styles.css        # (reuses existing table/panel styles; minor additions if needed) (Task 3)
  README.md                # inventory editor docs + normalization note (Task 4)
  test/inventory.test.js       # lib unit tests (Task 1)
  test/inventory-api.test.js   # route tests (Task 2)
  test/static.test.js          # extend: inventory markup served (Task 3)
```

---

### Task 1: `lib/inventory.js` — INI parse/serialize

**Files:**
- Create: `ansible-incus/lib/inventory.js`
- Test: `ansible-incus/test/inventory.test.js`

**Interfaces:**
- Produces:
  - `parseInventory(text: string)` → `InventoryModel` (see Data Model).
  - `serializeInventory(model: InventoryModel)` → `string` (ends with `\n`).
  - `inventoryNames(model)` → `{ groups: string[], hosts: string[] }` (plain groups only — names without `:`; hosts de-duplicated).

- [ ] **Step 1: Write the failing test** — `test/inventory.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInventory, serializeInventory, inventoryNames } from '../lib/inventory.js';

const SAMPLE = `# top comment
[ubuntu_servers]
# hosts below
192.168.1.217 ansible_user=ansible

[incus:vars]
ansible_connection=community.general.incus
`;

test('round-trips comments, groups, host vars, and :vars blocks byte-exact', () => {
  assert.equal(serializeInventory(parseInventory(SAMPLE)), SAMPLE);
});

test('parses groups and host vars into structure', () => {
  const m = parseInventory(SAMPLE);
  const group = m.sections.find((s) => s.type === 'group' && s.name === 'ubuntu_servers');
  const host = group.entries.find((e) => e.type === 'host');
  assert.equal(host.name, '192.168.1.217');
  assert.deepEqual(host.vars, { ansible_user: 'ansible' });
  // :vars block is preserved as a group whose lines are all comment entries (not host-parsed)
  const varsBlock = m.sections.find((s) => s.type === 'group' && s.name === 'incus:vars');
  assert.ok(varsBlock.entries.every((e) => e.type === 'comment'));
});

test('inventoryNames returns plain groups and hosts only', () => {
  const { groups, hosts } = inventoryNames(parseInventory(SAMPLE));
  assert.deepEqual(groups, ['ubuntu_servers']); // 'incus:vars' excluded
  assert.deepEqual(hosts, ['192.168.1.217']);
});

test('adding a host then serializing includes it', () => {
  const m = parseInventory('[web]\n');
  m.sections[0].entries.push({ type: 'host', name: 'web01', vars: { ansible_host: '10.0.0.1' } });
  assert.equal(serializeInventory(m), '[web]\nweb01 ansible_host=10.0.0.1\n');
});

test('empty text yields empty model; empty model serializes to a single newline', () => {
  assert.deepEqual(parseInventory(''), { sections: [] });
  assert.equal(serializeInventory({ sections: [] }), '\n');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd ansible-incus && npm test`
Expected: FAIL — `Cannot find module '../lib/inventory.js'`.

- [ ] **Step 3: Create `lib/inventory.js`**

```javascript
// Line-preserving INI inventory parser/serializer.
// Host lines inside a plain [group] are structured; everything else is preserved verbatim.

export function parseInventory(text) {
  const lines = text.split('\n');
  // A trailing '\n' produces a final '' element — drop it so round-trip doesn't add a blank line.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  const sections = [];
  let group = null;

  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      group = { type: 'group', name: header[1], entries: [] };
      sections.push(group);
      continue;
    }
    const trimmed = line.trim();
    const isComment = trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';');

    if (group && !isComment && !group.name.includes(':')) {
      const parts = trimmed.split(/\s+/);
      const name = parts.shift();
      const vars = {};
      for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq === -1) vars[p] = '';
        else vars[p.slice(0, eq)] = p.slice(eq + 1);
      }
      group.entries.push({ type: 'host', name, vars });
    } else if (group) {
      group.entries.push({ type: 'comment', text: line });
    } else {
      const last = sections[sections.length - 1];
      if (last && last.type === 'raw') last.lines.push(line);
      else sections.push({ type: 'raw', lines: [line] });
    }
  }
  return { sections };
}

export function serializeInventory(model) {
  const out = [];
  for (const s of model.sections || []) {
    if (s.type === 'raw') {
      out.push(...s.lines);
      continue;
    }
    out.push(`[${s.name}]`);
    for (const e of s.entries) {
      if (e.type === 'host') {
        const vars = Object.entries(e.vars || {})
          .map(([k, v]) => (v === '' ? k : `${k}=${v}`))
          .join(' ');
        out.push(vars ? `${e.name} ${vars}` : e.name);
      } else {
        out.push(e.text);
      }
    }
  }
  return out.join('\n') + '\n';
}

export function inventoryNames(model) {
  const groups = [];
  const hosts = new Set();
  for (const s of model.sections || []) {
    if (s.type !== 'group' || s.name.includes(':')) continue;
    groups.push(s.name);
    for (const e of s.entries) if (e.type === 'host') hosts.add(e.name);
  }
  return { groups, hosts: [...hosts] };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd ansible-incus && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/lib/inventory.js ansible-incus/test/inventory.test.js
git commit -m "feat: add line-preserving INI inventory parser and serializer"
```

---

### Task 2: `routes/inventory.js` — GET/PUT inventory

**Files:**
- Create: `ansible-incus/routes/inventory.js`
- Modify: `ansible-incus/server.js` (mount inventory routes)
- Test: `ansible-incus/test/inventory-api.test.js`

**Interfaces:**
- Consumes: `parseInventory`/`serializeInventory` (Task 1), `getConfig`, `asyncHandler`.
- Produces: `inventoryRoutes({ getConfig })` → Router with:
  - `GET /api/inventory` → the parsed `InventoryModel` (`{ sections: [] }` when the file doesn't exist).
  - `PUT /api/inventory` (body = `InventoryModel`) → serializes + writes `config.inventoryPath` (creating the parent dir), returns `{ ok: true }`.

- [ ] **Step 1: Create `routes/inventory.js`**

```javascript
import { Router } from 'express';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { asyncHandler } from '../lib/asyncHandler.js';
import { parseInventory, serializeInventory } from '../lib/inventory.js';

export function inventoryRoutes({ getConfig }) {
  const router = Router();

  router.get('/api/inventory', asyncHandler(async (_req, res) => {
    const cfg = await getConfig();
    try {
      const text = await readFile(cfg.inventoryPath, 'utf8');
      res.json(parseInventory(text));
    } catch (err) {
      if (err.code === 'ENOENT') return res.json({ sections: [] });
      throw err;
    }
  }));

  router.put('/api/inventory', asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const model = req.body && Array.isArray(req.body.sections) ? req.body : { sections: [] };
    const text = serializeInventory(model);
    await mkdir(dirname(cfg.inventoryPath), { recursive: true });
    await writeFile(cfg.inventoryPath, text, 'utf8');
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 2: Mount in `server.js`** — add the import and mount alongside the other `/api` routers (after `app.use('/api', requireAuth)`).

```javascript
import { inventoryRoutes } from './routes/inventory.js';
// ...inside createApp, with the other routers:
app.use(inventoryRoutes({ getConfig }));
```

- [ ] **Step 3: Write the failing test** — `test/inventory-api.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

async function appWithInventory() {
  const dir = await mkdtemp(join(tmpdir(), 'inv-'));
  const configPath = join(dir, 'config.json');
  const inventoryPath = join(dir, 'inventory.ini');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's';
  cfg.passwordHash = await hashPassword('pw');
  cfg.inventoryPath = inventoryPath;
  await saveConfig(configPath, cfg);
  return { app: createApp({ configPath }), inventoryPath };
}
async function agent(app) {
  const a = request.agent(app);
  await a.post('/login').send({ password: 'pw' });
  return a;
}

test('GET /api/inventory returns empty model when file is missing', async () => {
  const { app } = await appWithInventory();
  const a = await agent(app);
  const res = await a.get('/api/inventory');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { sections: [] });
});

test('PUT then GET round-trips and persists to disk', async () => {
  const { app, inventoryPath } = await appWithInventory();
  const a = await agent(app);
  const model = { sections: [
    { type: 'group', name: 'web', entries: [{ type: 'host', name: 'web01', vars: { ansible_user: 'admin' } }] },
  ]};
  assert.equal((await a.put('/api/inventory').send(model)).status, 200);
  const disk = await readFile(inventoryPath, 'utf8');
  assert.equal(disk, '[web]\nweb01 ansible_user=admin\n');
  const back = await a.get('/api/inventory');
  assert.equal(back.body.sections[0].entries[0].name, 'web01');
});

test('inventory routes require auth', async () => {
  const { app } = await appWithInventory();
  assert.equal((await request(app).get('/api/inventory')).status, 401);
});
```

- [ ] **Step 4: Run test to verify it fails then passes**

Run: `cd ansible-incus && npm test`
Expected: FAIL first (module/route missing); after Steps 1–2, PASS. All prior tests remain green.

- [ ] **Step 5: Commit**

```bash
git add ansible-incus/routes/inventory.js ansible-incus/server.js ansible-incus/test/inventory-api.test.js
git commit -m "feat: add inventory read/write API"
```

---

### Task 3: Frontend — Inventory tab + Adhoc autocomplete

**Files:**
- Modify: `ansible-incus/public/index.html`, `ansible-incus/public/app.js`, `ansible-incus/public/styles.css`
- Test: `ansible-incus/test/static.test.js` (extend)

**Interfaces:**
- Consumes: `GET/PUT /api/inventory`; reuses `$`, `api`, `esc`, nav switching.
- Produces: the Inventory editor UI + an autocomplete Adhoc host field. Verified manually + a static assertion.

- [ ] **Step 1: `index.html`** — add the nav entry, the Inventory view, and the adhoc datalist.

Add to `<nav class="nav">` (after the `history` link):

```html
      <a data-view="inventory">⊞ Inventory</a>
```

Change the adhoc host input to use a datalist, and add the datalist element right after it:

```html
              <input id="ahPattern" class="mono" list="ahPatternList" placeholder="host pattern (e.g. all)" />
              <datalist id="ahPatternList"></datalist>
```

Add the Inventory view after the `#history` view:

```html
        <div class="view" id="inventory">
          <div class="row">
            <div class="panel" style="width:250px">
              <h2>Groups</h2>
              <div id="invGroups"></div>
              <div class="foot"><button id="invAddGroup" class="btn tiny">+ Add group</button></div>
            </div>
            <div class="panel grow">
              <div class="statusbar" style="justify-content:space-between">
                <h2 id="invHostsTitle" style="margin:0">Hosts</h2>
                <button id="invAddHost" class="btn tiny">+ Add host</button>
              </div>
              <table id="invHostsTable"></table>
              <div class="foot">
                <button id="invSave" class="btn green tiny">Save inventory</button>
                <span id="invMsg" class="hint"></span>
              </div>
            </div>
          </div>
        </div>
```

- [ ] **Step 2: `styles.css`** — add editable-cell sizing (append; reuses existing `.panel`/`.pb`/`table` styles).

```css
#invHostsTable input{padding:6px 8px;width:100%}
.pb.invgroup{cursor:pointer}
```

- [ ] **Step 3: `app.js`** — append the inventory editor + datalist logic (reuses `$`, `api`, `esc`).

```javascript
// ---- Inventory editor (Phase 3) ----
let invModel = { sections: [] };
let invActive = 0; // index into editable (plain) group sections

function invPlainGroups() {
  // editable groups = group sections whose name has no ':'
  return invModel.sections.filter((s) => s.type === 'group' && !s.name.includes(':'));
}

async function loadInventory() {
  invModel = await (await api('/api/inventory')).json();
  if (!invModel.sections) invModel = { sections: [] };
  renderInvGroups();
  renderInvHosts();
  populatePatternList();
}

function renderInvGroups() {
  const groups = invPlainGroups();
  if (invActive >= groups.length) invActive = 0;
  $('invGroups').innerHTML = groups.map((g, i) =>
    `<div class="pb invgroup${i === invActive ? ' active' : ''}" data-i="${i}">
       <span class="name">${esc(g.name)}</span>
       <span class="hint">${g.entries.filter((e) => e.type === 'host').length}</span>
     </div>`).join('') || '<p class="hint">No groups yet.</p>';
  $('invGroups').querySelectorAll('.invgroup').forEach((row) =>
    row.addEventListener('click', () => { invActive = +row.dataset.i; renderInvGroups(); renderInvHosts(); }));
}

function renderInvHosts() {
  const groups = invPlainGroups();
  const group = groups[invActive];
  $('invHostsTitle').textContent = group ? `Hosts in "${group.name}"` : 'Hosts';
  if (!group) { $('invHostsTable').innerHTML = ''; return; }
  const hosts = group.entries.filter((e) => e.type === 'host');
  let html = '<tr><th>Host</th><th>Vars (key=value, space-separated)</th><th></th></tr>';
  hosts.forEach((h, i) => {
    const vars = Object.entries(h.vars || {}).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(' ');
    html += `<tr><td><input class="mono ihost" data-i="${i}" value="${esc(h.name)}"></td>
      <td><input class="mono ivars" data-i="${i}" value="${esc(vars)}"></td>
      <td><button class="btn tiny red irm" data-i="${i}">Remove</button></td></tr>`;
  });
  if (!hosts.length) html += '<tr><td colspan="3" class="hint" style="padding:14px">No hosts — click “+ Add host”.</td></tr>';
  $('invHostsTable').innerHTML = html;
  // wire edits back into the model
  const tbl = $('invHostsTable');
  tbl.querySelectorAll('.ihost').forEach((el) => el.addEventListener('change', () => { hosts[+el.dataset.i].name = el.value.trim(); }));
  tbl.querySelectorAll('.ivars').forEach((el) => el.addEventListener('change', () => {
    const vars = {};
    for (const p of el.value.trim().split(/\s+/).filter(Boolean)) {
      const eq = p.indexOf('='); if (eq === -1) vars[p] = ''; else vars[p.slice(0, eq)] = p.slice(eq + 1);
    }
    hosts[+el.dataset.i].vars = vars;
  }));
  tbl.querySelectorAll('.irm').forEach((el) => el.addEventListener('click', () => {
    const target = hosts[+el.dataset.i];
    group.entries = group.entries.filter((e) => e !== target);
    renderInvGroups(); renderInvHosts();
  }));
}

$('invAddGroup').addEventListener('click', () => {
  const name = prompt('New group name:');
  if (!name) return;
  invModel.sections.push({ type: 'group', name: name.trim(), entries: [] });
  invActive = invPlainGroups().length - 1;
  renderInvGroups(); renderInvHosts();
});
$('invAddHost').addEventListener('click', () => {
  const group = invPlainGroups()[invActive];
  if (!group) return;
  group.entries.push({ type: 'host', name: 'newhost', vars: {} });
  renderInvHosts();
});
$('invSave').addEventListener('click', async () => {
  const res = await api('/api/inventory', { method: 'PUT', body: JSON.stringify(invModel) });
  $('invMsg').textContent = res.ok ? 'Saved' : 'Save failed';
  if (res.ok) populatePatternList();
});

function populatePatternList() {
  const groups = invPlainGroups();
  const hosts = new Set();
  groups.forEach((g) => g.entries.forEach((e) => { if (e.type === 'host') hosts.add(e.name); }));
  const names = ['all', ...groups.map((g) => g.name), ...hosts];
  $('ahPatternList').innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
}

document.querySelector('.nav a[data-view="inventory"]').addEventListener('click', loadInventory);
```

> Note: call `populatePatternList()` once inside the existing `boot()` after login (fetch inventory
> once so the Adhoc datalist is populated even before the Inventory tab is opened) — add
> `await loadInventory();` near the end of `boot()`.

- [ ] **Step 4: Extend `test/static.test.js`**

```javascript
test('GET / includes the inventory tab and adhoc datalist', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="inventory"/);
  assert.match(res.text, /id="ahPatternList"/);
  assert.match(res.text, /id="invHostsTable"/);
});
```

- [ ] **Step 5: Run tests + manual smoke**

Run: `cd ansible-incus && npm test` → all green (57 prior + new static assertion).
Manual: `npm start`, log in, open **Inventory** → **+ Add group** (`web`), select it, **+ Add host** and edit host + vars (`ansible_user=admin`), **Save inventory**; confirm `data/inventory.ini` (or your `inventoryPath`) now contains `[web]` + the host line. Open **Adhoc** and confirm the host field autocompletes `all`, `web`, and the host name. Register the repo's `ansible/hosts.example` as the `inventoryPath` and confirm its comments survive a Save.

- [ ] **Step 6: Commit**

```bash
git add ansible-incus/public/index.html ansible-incus/public/app.js ansible-incus/public/styles.css ansible-incus/test/static.test.js
git commit -m "feat: add inventory editor UI and adhoc host autocomplete"
```

---

### Task 4: Docs — inventory editor

**Files:**
- Modify: `ansible-incus/README.md`

- [ ] **Step 1: Add an "Inventory" section to `README.md`**

```markdown
## Inventory

The **Inventory** tab edits the INI inventory at `config.inventoryPath` (`data/inventory.ini` by
default): add/remove groups and hosts and per-host vars (`key=value`). Group and host names
autocomplete in the **Adhoc** host-pattern field. When an inventory file is present it is passed to
runs with `-i`.

Editing preserves comments and `[group:vars]`/`[group:children]` blocks; host lines are normalized
to single-space `key=value` form on save. You can point `inventoryPath` at an existing inventory
(e.g. the repo's `ansible/hosts`) from Settings.
```

- [ ] **Step 2: Confirm suite still green**

Run: `cd ansible-incus && npm test`
Expected: all tests PASS (no code changed).

- [ ] **Step 3: Commit**

```bash
git add ansible-incus/README.md
git commit -m "docs: document the inventory editor"
```

---

## Self-Review

**Spec coverage (Phase 3 — Inventory):**
- Parse/serialize a standard INI inventory (groups → hosts with optional per-host vars), round-trips cleanly (tested) → Task 1. ✅
- Group names feed the Adhoc host-pattern dropdown → Task 3 (`<datalist>` populated from `inventoryNames`/`populatePatternList`). ✅
- Shown in the Inventory editor → Task 3 (groups list + hosts table). ✅
- Read/write the inventory file → Task 2 (`GET/PUT /api/inventory`). ✅
- Deferred (correctly out of Phase 3): scheduler + notifications (Phase 4); ansible-lint, Vault editor, Dockerfile, hardening (Phase 5). Inline end-of-line comments on host lines and exotic INI features are intentionally not modeled (documented normalization).

**Placeholder scan:** No TBD/TODO; class names and all code are plain ASCII.

**Type consistency:** `parseInventory`/`serializeInventory`/`inventoryNames`, the `{ sections: [...] }` model with `raw`/`group`/`host`/`comment` shapes, and `inventoryRoutes({ getConfig })` are used consistently across Tasks 1–3. The client `invModel` mirrors the server model exactly and is round-tripped whole on PUT (so preserved `raw`/`comment`/`:vars` sections are never lost).

## Follow-on Plans
- **Phase 4:** node-cron scheduler (`lib/scheduler.js`) reusing the Phase 2 runner + webhook notifications (`lib/notify.js`).
- **Phase 5:** ansible-lint button, Vault decrypt/encrypt in the editor, Dockerfile, log-redaction hardening. Also carry the Phase 1–2 follow-ups logged in `.superpowers/sdd/progress.md`.
```
