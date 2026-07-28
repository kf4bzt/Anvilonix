# Image Lifecycle & Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin delete individual local images and one-click prune cached, not-in-use images from the Image Center.

**Architecture:** A `deleteImage` client method + an extended `normalizeLocalImage` + a pure `pruneCachedImages(client)` back two admin routes (DELETE one, POST prune). The Image Center's local view gains per-row Delete + a prune button; prune relies on Incus refusing in-use images and reports removed/freed/skipped.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS (no build step).

## Global Constraints

- ESM only; Node 22; no new dependencies.
- Delete + prune routes are `requireRole('admin')`; browse GET routes stay any-authed.
- Prune targets only `cached` images; it never deletes a non-cached (user-uploaded) image.
- Prune never fails on an in-use image — it catches the error and counts it as skipped.
- Incus in-use errors carry `expose: true` and surface via the existing error middleware — do not wrap `deleteImage` in the DELETE route in try/catch.
- Frontend: every value interpolated into `innerHTML` wrapped in `escapeHtml()` (XSS).
- Fingerprint validation regex: `/^[a-f0-9]{6,64}$/i`.

---

### Task 1: Backend building blocks (client method, normalizer fields, prune lib)

**Files:**
- Modify: `incus-control/lib/incusClient.js` (add `deleteImage`)
- Modify: `incus-control/lib/imageNormalize.js` (add size/cached/lastUsedAt/uploadedAt)
- Modify: `incus-control/test/imageNormalize.test.js` (update deepEqual + new case)
- Create: `incus-control/lib/imagePrune.js`
- Test: `incus-control/test/imagePrune.test.js`

**Interfaces:**
- Produces: `client.deleteImage(fingerprint)`; `normalizeLocalImage(img)` now also returns `{ size, cached, lastUsedAt, uploadedAt }`; `pruneCachedImages(client) -> { removed, freed, skipped }`.

- [ ] **Step 1: Write the failing tests**

Update `incus-control/test/imageNormalize.test.js` — change the first test's expected object and add a new test. Replace the first test's assertion:
```js
  assert.deepEqual(out, { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: 'Debian 12', size: 0, cached: false, lastUsedAt: '', uploadedAt: '' });
```
And append a new test:
```js
test('maps size, cached, and last-used (zero time becomes empty)', () => {
  const used = normalizeLocalImage({ fingerprint: 'ff00', properties: {}, size: 2048, cached: true, last_used_at: '2026-07-01T10:00:00Z', uploaded_at: '2026-06-01T09:00:00Z' });
  assert.equal(used.size, 2048);
  assert.equal(used.cached, true);
  assert.equal(used.lastUsedAt, '2026-07-01T10:00:00Z');
  assert.equal(used.uploadedAt, '2026-06-01T09:00:00Z');
  const never = normalizeLocalImage({ fingerprint: 'ff01', properties: {}, cached: false, last_used_at: '0001-01-01T00:00:00Z' });
  assert.equal(never.lastUsedAt, '');
  assert.equal(never.size, 0);
});
```

Create `incus-control/test/imagePrune.test.js`:
```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneCachedImages } from '../lib/imagePrune.js';

function fakeClient() {
  const deleted = [];
  const client = {
    listImages: async () => [
      { fingerprint: 'aaaa1111', cached: true, size: 100 },
      { fingerprint: 'bbbb2222', cached: false, size: 200 }, // not cached -> never touched
      { fingerprint: 'cccc3333', cached: true, size: 300 },  // in use -> skipped
    ],
    deleteImage: async (fp) => { deleted.push(fp); if (fp === 'cccc3333') throw new Error('image in use'); return { status: 'Success' }; },
  };
  client.deleted = deleted;
  return client;
}

test('prunes cached images, skips in-use and never touches non-cached', async () => {
  const client = fakeClient();
  const result = await pruneCachedImages(client);
  assert.deepEqual(result, { removed: 1, freed: 100, skipped: 1 });
  assert.deepEqual(client.deleted, ['aaaa1111', 'cccc3333']); // bbbb2222 (non-cached) never attempted
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/imagePrune.test.js test/imageNormalize.test.js`
Expected: FAIL — `imagePrune.js` missing; the normalize deepEqual fails on the new fields.

- [ ] **Step 3: Implement**

In `incus-control/lib/incusClient.js`, add after the `listImages` line:
```js
    deleteImage: (fingerprint) => call('DELETE', `/1.0/images/${enc(fingerprint)}`),
```

Replace the body of `normalizeLocalImage` in `incus-control/lib/imageNormalize.js`:
```js
export function normalizeLocalImage(img) {
  const props = img.properties || {};
  const alias = (img.aliases && img.aliases[0] && img.aliases[0].name)
    || (img.fingerprint ? img.fingerprint.slice(0, 12) : '');
  const lastUsed = img.last_used_at;
  return {
    alias,
    os: props.os || '',
    release: props.release || '',
    arch: img.architecture || '',
    type: img.type || 'container',
    fingerprint: img.fingerprint || '',
    description: props.description || '',
    size: Number(img.size) || 0,
    cached: Boolean(img.cached),
    lastUsedAt: (lastUsed && !lastUsed.startsWith('0001-01-01')) ? lastUsed : '',
    uploadedAt: img.uploaded_at || '',
  };
}
```

Create `incus-control/lib/imagePrune.js`:
```js
// Remove cached (auto-pulled) local images that Incus will let go — skip any in use.
// Relies on Incus refusing to delete an in-use image (caught and counted as skipped).
export async function pruneCachedImages(client) {
  const images = await client.listImages();
  let removed = 0;
  let freed = 0;
  let skipped = 0;
  for (const img of (Array.isArray(images) ? images : [])) {
    if (!img.cached) continue;
    try {
      await client.deleteImage(img.fingerprint);
      removed += 1;
      freed += Number(img.size) || 0;
    } catch {
      skipped += 1;
    }
  }
  return { removed, freed, skipped };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/imagePrune.test.js test/imageNormalize.test.js`
Expected: PASS. Then run the full suite `node --test` — expect all pass (the extended normalizer is backward-compatible; no other test asserts the exact local-image shape).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/lib/imageNormalize.js incus-control/lib/imagePrune.js incus-control/test/imageNormalize.test.js incus-control/test/imagePrune.test.js
git commit -m "feat(incus-control): deleteImage + image size/cached fields + prune lib"
```

---

### Task 2: Admin delete + prune routes

**Files:**
- Modify: `incus-control/routes/images.js`
- Test: `incus-control/test/images-api.test.js` (extend)

**Interfaces:**
- Consumes: Task 1's `client.deleteImage` and `pruneCachedImages`; the existing `clientFor(req, res)` helper in `imageRoutes`.
- Produces: `DELETE /api/servers/:serverId/images/:fingerprint` (admin); `POST /api/servers/:serverId/images/prune` (admin).

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/images-api.test.js`:
```js
import { makeApp as makeApp2, loggedInAgent as login2 } from './_agent.js';

function pruneFactory() {
  const calls = [];
  const client = {
    serverInfo: async () => ({ environment: { architectures: ['x86_64'] } }),
    listImages: async () => [
      { fingerprint: 'aaaa1111', cached: true, size: 100 },
      { fingerprint: 'bbbb2222', cached: false, size: 200 },
      { fingerprint: 'cccc3333', cached: true, size: 300 },
    ],
    deleteImage: async (fp) => { calls.push(fp); if (fp === 'cccc3333') throw Object.assign(new Error('image in use'), { statusCode: 400, expose: true }); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}

async function seededPrune(users) {
  const factory = pruneFactory();
  const { app } = await makeApp2({ users, clientFactory: factory });
  const admin = await login2(app);
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('admin can delete a local image; bad fingerprint 400; unknown server 404; non-admin 403', async () => {
  const { app, factory, serverId } = await seededPrune([{ username: 'op', role: 'operator' }]);
  const admin = await login2(app);
  assert.equal((await admin.delete(`/api/servers/${serverId}/images/aaaa1111`)).status, 200);
  assert.ok(factory.calls.includes('aaaa1111'));
  assert.equal((await admin.delete(`/api/servers/${serverId}/images/not-hex!`)).status, 400);
  assert.equal((await admin.delete(`/api/servers/nope/images/aaaa1111`)).status, 404);
  const op = await login2(app, 'pw', 'op');
  assert.equal((await op.delete(`/api/servers/${serverId}/images/aaaa1111`)).status, 403);
});

test('admin prune reports removed/freed/skipped; non-admin 403', async () => {
  const { app, serverId } = await seededPrune([{ username: 'op', role: 'operator' }]);
  const admin = await login2(app);
  const res = await admin.post(`/api/servers/${serverId}/images/prune`).send({});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { removed: 1, freed: 100, skipped: 1 });
  const op = await login2(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/images/prune`).send({})).status, 403);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/images-api.test.js`
Expected: FAIL — the delete/prune routes don't exist (404 / `Cannot DELETE`).

- [ ] **Step 3: Implement**

In `incus-control/routes/images.js`, add these imports near the top:
```js
import { requireRole } from '../auth/auth.js';
import { pruneCachedImages } from '../lib/imagePrune.js';
```
Inside `imageRoutes(...)`, after `const router = Router();`, add:
```js
  const admin = requireRole('admin');
  const FINGERPRINT_RE = /^[a-f0-9]{6,64}$/i;
```
Then, before `return router;`, add:
```js
  router.delete('/api/servers/:serverId/images/:fingerprint', admin, asyncHandler(async (req, res) => {
    if (!FINGERPRINT_RE.test(req.params.fingerprint)) return res.status(400).json({ error: 'invalid image fingerprint' });
    const c = await clientFor(req, res); if (!c) return;
    await c.deleteImage(req.params.fingerprint);
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/images/prune', admin, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    res.json(await pruneCachedImages(c));
  }));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/images-api.test.js`
Expected: PASS. Then the full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/images.js incus-control/test/images-api.test.js
git commit -m "feat(incus-control): admin image delete + prune routes"
```

---

### Task 3: Image Center local delete + prune UI

**Files:**
- Modify: `incus-control/public/app.js` (`renderImageCatalog` + `deleteLocalImage`/`pruneImages`/`reloadLocalImages`)
- Test: `incus-control/test/image-cleanup-ui.test.js`

**Interfaces:**
- Consumes: `imagesCache`, `imageCatalogSource`, `imageMatchesWorkload`, `openImageLaunch`, `escapeHtml`, `fmtBytes`, `fmtDate`, `api`, `toast`, `document.body.dataset.role`, `$`.
- Produces: `deleteLocalImage(fingerprint)`, `pruneImages()`, `reloadLocalImages()`; DOM `data-delete-image` buttons, `#image-prune` button, Size/Last-used columns in the local view.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/image-cleanup-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Image Center local view wires delete + prune', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /function deleteLocalImage\(/);
  assert.match(js, /function pruneImages\(/);
  assert.match(js, /function reloadLocalImages\(/);
  assert.match(js, /data-delete-image=/);
  assert.match(js, /id="image-prune"/);
  assert.match(js, /images\/prune/);
  assert.match(js, /\/images\/\$\{encodeURIComponent\(fingerprint\)\}/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/image-cleanup-ui.test.js`
Expected: FAIL — functions/markers absent.

- [ ] **Step 3: Implement — replace `renderImageCatalog`**

In `incus-control/public/app.js`, replace the entire `function renderImageCatalog() { … }` with:
```js
function renderImageCatalog() {
  const isLocal = imageCatalogSource === 'local';
  const isAdmin = document.body.dataset.role === 'admin';
  const list = (imagesCache[imageCatalogSource] || []).filter((i) => imageMatchesWorkload(i, imageCatalogSource, imageCatalogWorkload));
  const workloadType = imageCatalogWorkload === 'container' ? 'container' : 'virtual-machine';
  const actionLabel = imageCatalogWorkload === 'container' ? 'Launch container' : 'Launch VM';
  const workloadLabel = imageCatalogWorkload === 'container' ? 'Container images' : 'Virtual machine images';
  const rows = list.slice(0, 200).map((i, index) => {
    const launch = `<button class="primary compact op-only" data-launch-image="${index}">${actionLabel}</button>`;
    if (!isLocal) {
      return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.variant || i.type || '—')}</td><td class="catalog-action">${launch}</td></tr>`;
    }
    const del = isAdmin ? `<button class="ghost compact admin-only" data-delete-image="${escapeHtml(i.fingerprint)}">Delete</button>` : '';
    return `<tr><td>${escapeHtml(i.alias || i.fingerprint?.slice(0, 12) || '—')}</td><td>${escapeHtml(i.os || '—')}</td><td>${escapeHtml(i.release || '—')}</td><td>${escapeHtml(i.type || '—')}</td><td>${escapeHtml(fmtBytes(i.size))}</td><td>${escapeHtml(i.lastUsedAt ? fmtDate(i.lastUsedAt) : 'never')}</td><td class="catalog-action">${launch}${del}</td></tr>`;
  }).join('');
  const headCols = isLocal
    ? '<th>Alias</th><th>OS</th><th>Release</th><th>Type</th><th>Size</th><th>Last used</th><th><span class="sr-only">Actions</span></th>'
    : '<th>Alias</th><th>OS</th><th>Release</th><th>Type / variant</th><th><span class="sr-only">Actions</span></th>';
  const colspan = isLocal ? 7 : 5;
  const pruneBtn = (isLocal && isAdmin) ? '<button class="ghost admin-only" id="image-prune" type="button">Clean up cached images</button>' : '';
  $('#center-resources').innerHTML = `<div class="image-catalog-switcher"><div class="catalog-toolbar" aria-label="Workload type"><button class="tab ${imageCatalogWorkload === 'container' ? 'active' : ''}" data-image-workload="container">Container images</button><button class="tab ${imageCatalogWorkload === 'vm' ? 'active' : ''}" data-image-workload="vm">Virtual machine images</button></div><div class="catalog-toolbar" aria-label="Image source"><button class="tab ${imageCatalogSource === 'remote' ? 'active' : ''}" data-image-source="remote">Remote catalog</button><button class="tab ${imageCatalogSource === 'local' ? 'active' : ''}" data-image-source="local">Local images</button><span class="muted">${list.length} ${workloadLabel.toLowerCase()}</span>${pruneBtn}</div></div><div class="center-table-wrap"><table><thead><tr>${headCols}</tr></thead><tbody>${rows || `<tr><td colspan="${colspan}" class="center-empty">No ${workloadLabel.toLowerCase()} found in the ${isLocal ? 'local image store' : 'remote catalog'}.</td></tr>`}</tbody></table></div>`;
  document.querySelectorAll('[data-image-workload]').forEach((button) => button.addEventListener('click', () => { imageCatalogWorkload = button.dataset.imageWorkload; renderImageCatalog(); }));
  document.querySelectorAll('[data-image-source]').forEach((button) => button.addEventListener('click', () => { imageCatalogSource = button.dataset.imageSource; renderImageCatalog(); }));
  document.querySelectorAll('[data-launch-image]').forEach((button) => button.addEventListener('click', () => openImageLaunch(list[Number(button.dataset.launchImage)], imageCatalogSource, workloadType)));
  document.querySelectorAll('[data-delete-image]').forEach((button) => button.addEventListener('click', () => deleteLocalImage(button.dataset.deleteImage)));
  const prune = $('#image-prune'); if (prune) prune.addEventListener('click', pruneImages);
}

// Reload only the local catalog and re-render, staying on the local view
// (loadImageCenter() resets the source to 'remote', which we don't want after a delete).
async function reloadLocalImages() {
  const local = await api('GET', `/api/servers/${currentServer}/images/local`).catch(() => []);
  imagesCache.local = Array.isArray(local) ? local : [];
  renderImageCatalog();
}

async function deleteLocalImage(fingerprint) {
  if (!fingerprint || !confirm('Delete this local image? It can be re-downloaded later if still available upstream.')) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/images/${encodeURIComponent(fingerprint)}`);
    toast('Image deleted.', 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}

async function pruneImages() {
  if (!confirm('Remove all cached images that are not currently in use?')) return;
  try {
    const r = await api('POST', `/api/servers/${currentServer}/images/prune`);
    toast(`${r.removed} removed · ${fmtBytes(r.freed)} freed · ${r.skipped} in use skipped`, 'success');
    await reloadLocalImages();
  } catch (e) { toast(e.message, 'error'); }
}
```

- [ ] **Step 4: Run checks**

Run: `cd incus-control && node --test test/image-cleanup-ui.test.js && node --check public/app.js`
Expected: PASS; `node --check` prints nothing. Then run the full suite `node --test` (the remote catalog markup is unchanged, so existing image-center tests still pass).

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/app.js incus-control/test/image-cleanup-ui.test.js
git commit -m "feat(incus-control): Image Center local delete + prune UI"
```

---

### Task 4: Docs — CHANGELOG, ROADMAP, version bump

**Files:**
- Modify: `incus-control/CHANGELOG.md`
- Modify: `incus-control/ROADMAP.md`
- Modify: `incus-control/package.json`

- [ ] **Step 1: CHANGELOG entry**

In `incus-control/CHANGELOG.md`, add as the new top block:
```markdown
## v0.2.0-alpha.26 — Image Lifecycle & Cleanup

- Added admin delete for individual local images, and a one-click "Clean up cached images" that removes cached, not-in-use images (reporting removed / freed / skipped).
- The Image Center's local view now shows image size and last-used.
- Second Milestone 3 (Infrastructure Management) sub-project.

```

- [ ] **Step 2: ROADMAP note**

In `incus-control/ROADMAP.md`, under `## Milestone 3 — Infrastructure Management (v0.4)`, replace `- Image lifecycle and cleanup` with:
```markdown
- Image lifecycle and cleanup — ✅ Delivered (v0.2.0-alpha.26)
```

- [ ] **Step 3: Version bump**

In `incus-control/package.json`, change `"version": "0.2.0-alpha.25"` to `"version": "0.2.0-alpha.26"`.

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS — all tests.

- [ ] **Step 5: Commit**

```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): image cleanup changelog + roadmap + version bump"
```

---

## Delivery (after all tasks merge to main)

Runtime change — build/push a new image and bump the manifest, same GitOps path as `:v33`:

```bash
podman build -t 192.168.1.156:5000/incus-control:v34 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v34
# then bump k8s/incus-control/deployment.yaml :v33 -> :v34 and push main; ArgoCD rolls it out
```

Separate, user-gated step — do not build/deploy without confirmation.
