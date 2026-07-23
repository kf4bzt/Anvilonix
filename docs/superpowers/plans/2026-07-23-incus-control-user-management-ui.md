# Incus Control — User Management UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give admins a UI to create/delete users and assign them to one of three groups (Admin / Lab / View only), driving the existing `/api/users` backend, plus backend test coverage for that API.

**Architecture:** No backend source changes — `routes/users.js` already implements admin-gated CRUD. Add a test file covering it. Add an admin-only Users modal to the SPA (`index.html` markup + `app.js` wiring) that presents the internal roles `admin`/`operator`/`viewer` as `Admin`/`Lab`/`View only`.

**Tech Stack:** Node.js/Express ESM, `node:test` + `supertest`, native browser DOM (no framework, no build step).

## Global Constraints

- Keep internal role names `admin`/`operator`/`viewer` unchanged. UI labels only: `admin`→`Admin`, `operator`→`Lab`, `viewer`→`View only`.
- Build all DOM from user data with `document.createElement` + `textContent` — never `innerHTML` with API data (XSS).
- Server is authoritative for all guards (last-admin, self-delete, duplicate, role gate). The `.admin-only` CSS class is cosmetic only.
- Use the existing `api(method, path, body)` helper (throws `Error(json.error)` on non-2xx) and `$(sel)` shortcut in `app.js`.
- Test harness: `makeApp({ users })` always seeds `admin`/`pw` (role admin) and adds each extra user with password `pw`; `loggedInAgent(app, password='pw', username='admin')`.

---

### Task 1: Backend coverage test for `/api/users`

**Files:**
- Create: `incus-control/test/users-api.test.js`

**Interfaces:**
- Consumes: `makeApp`, `loggedInAgent` from `./_agent.js`. Endpoints: `GET/POST /api/users`, `PUT/DELETE /api/users/:id`. List items shape `{ id, username, role, createdAt }`.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Write the test file**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('admin creates, lists, and validates users; passwordHash never leaks', async () => {
  const { app } = await makeApp();
  const ad = await loggedInAgent(app);

  // create
  const created = await ad.post('/api/users').send({ username: 'lab1', password: 'secret1', role: 'operator' });
  assert.equal(created.status, 201);
  assert.equal(created.body.role, 'operator');
  assert.equal(created.body.username, 'lab1');
  assert.equal('passwordHash' in created.body, false);

  // list includes admin + lab1, no hashes
  const list = await ad.get('/api/users');
  assert.equal(list.status, 200);
  assert.ok(list.body.some((u) => u.username === 'lab1' && u.role === 'operator'));
  assert.ok(list.body.every((u) => !('passwordHash' in u)));

  // validation
  assert.equal((await ad.post('/api/users').send({ username: 'lab1', password: 'x', role: 'viewer' })).status, 409); // dup
  assert.equal((await ad.post('/api/users').send({ username: 'x', password: 'x', role: 'nope' })).status, 400); // bad role
  assert.equal((await ad.post('/api/users').send({ username: 'x', role: 'viewer' })).status, 400); // no password
  assert.equal((await ad.post('/api/users').send({ username: 'bad name', password: 'x', role: 'viewer' })).status, 400); // bad username
});

test('admin changes role and resets password; new password works to log in', async () => {
  const { app } = await makeApp({ users: [{ username: 'u1', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const u1 = (await ad.get('/api/users')).body.find((u) => u.username === 'u1');

  // change role viewer -> operator
  assert.equal((await ad.put(`/api/users/${u1.id}`).send({ role: 'operator' })).status, 200);
  assert.equal((await ad.get('/api/users')).body.find((u) => u.id === u1.id).role, 'operator');

  // reset password, then log in with the new one
  assert.equal((await ad.put(`/api/users/${u1.id}`).send({ password: 'brandnew' })).status, 200);
  const relog = await loggedInAgent(app, 'brandnew', 'u1');
  assert.equal((await relog.get('/api/me')).body.username, 'u1');
});

test('guards: last admin cannot be demoted or deleted; cannot delete yourself', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }] });
  const ad = await loggedInAgent(app);
  const me = (await ad.get('/api/me')).body;
  const adminUser = (await ad.get('/api/users')).body.find((u) => u.username === 'admin');

  assert.equal((await ad.put(`/api/users/${adminUser.id}`).send({ role: 'operator' })).status, 400); // demote last admin
  assert.equal((await ad.delete(`/api/users/${adminUser.id}`)).status, 400); // delete self (is last admin) -> 400

  // delete a normal user works
  const op = (await ad.get('/api/users')).body.find((u) => u.username === 'op');
  assert.equal((await ad.delete(`/api/users/${op.id}`)).status, 200);
  assert.equal((await ad.get('/api/users')).body.some((u) => u.username === 'op'), false);
});

test('non-admins are forbidden from all /api/users routes', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  for (const u of ['op', 'val']) {
    const ag = await loggedInAgent(app, 'pw', u);
    assert.equal((await ag.get('/api/users')).status, 403);
    assert.equal((await ag.post('/api/users').send({ username: 'z', password: 'z', role: 'viewer' })).status, 403);
    assert.equal((await ag.put('/api/users/anything').send({ role: 'admin' })).status, 403);
    assert.equal((await ag.delete('/api/users/anything')).status, 403);
  }
});
```

- [ ] **Step 2: Run the test to verify it passes against the existing API**

Run: `cd incus-control && node --test test/users-api.test.js`
Expected: PASS (all 4 tests). This is a coverage test over already-shipped code. If any assertion fails, the mismatch is between this test's expectation and `routes/users.js` behavior — read that file and correct the TEST to the real contract (do NOT change `routes/users.js`; it is out of scope). One known subtlety: deleting the currently-logged-in admin returns 400 because that admin is also the last admin — the "cannot delete yourself" and "cannot delete the last admin" guards both apply; either 400 error message is acceptable.

- [ ] **Step 3: Run the full suite to confirm nothing else broke**

Run: `cd incus-control && npm test`
Expected: all tests pass (previously 70 passing; now +4).

- [ ] **Step 4: Commit**

```bash
cd incus-control
git add test/users-api.test.js
git commit -m "test(incus-control): cover /api/users CRUD, guards, and admin gate"
```

---

### Task 2: Admin-only Users management UI

**Files:**
- Modify: `incus-control/public/index.html` (add header button + `#users-dialog`)
- Modify: `incus-control/public/app.js` (add label maps, open/load/create/change-role/reset-password/delete functions, and event wiring)
- Modify: `incus-control/test/static.test.js` (assert the new markup is served)

**Interfaces:**
- Consumes: existing `$(sel)`, `api(method, path, body)` helpers in `app.js`; existing `.admin-only` CSS (hides element unless `body[data-role="admin"]`); `/api/users` endpoints.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Add the static-markup assertions (failing test first)**

In `incus-control/test/static.test.js`, add these two lines inside the existing `test('serves the SPA shell at /', ...)` block, after the `id="resource-editor-dialog"` assertion:

```js
  assert.match(res.text, /id="users-dialog"/);
  assert.match(res.text, /id="users-btn"/);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="users-dialog"` / `id="users-btn"` not found (markup not added yet).

- [ ] **Step 3: Add the header button in `index.html`**

In `incus-control/public/index.html`, in the `<header>`, add a Users button. Place it immediately after the `resources-btn` line (line ~30):

```html
      <button id="users-btn" class="admin-only" title="Manage users">Users</button>
```

- [ ] **Step 4: Add the `#users-dialog` markup in `index.html`**

Add this dialog immediately after the closing `</dialog>` of `#resources-dialog` (before `#resource-editor-dialog`):

```html
  <dialog id="users-dialog">
    <div class="images-head">
      <h2>Users</h2>
      <span class="spacer"></span>
      <button type="button" id="users-close">Close</button>
    </div>
    <form id="new-user-form" class="snap-row">
      <input id="nu-name" placeholder="username" autocomplete="off" />
      <input id="nu-pass" type="password" placeholder="password" autocomplete="new-password" />
      <select id="nu-role">
        <option value="admin">Admin</option>
        <option value="operator" selected>Lab</option>
        <option value="viewer">View only</option>
      </select>
      <button type="submit">Create user</button>
      <span id="users-error" class="error"></span>
    </form>
    <p class="muted">Admin = full control · Lab = create/run/delete instances · View only = read-only.</p>
    <div class="images-table-wrap">
      <table id="users-table">
        <thead><tr><th>Username</th><th>Group</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </dialog>
```

- [ ] **Step 5: Add the label maps and functions in `app.js`**

In `incus-control/public/app.js`, add this block immediately before the event-wiring section (just before the line `$('#logout').addEventListener(...)` near line 458):

```js
// --- Users management (admin only) ---------------------------------------
const ROLE_LABELS = { admin: 'Admin', operator: 'Lab', viewer: 'View only' };
const ROLE_OPTIONS = [['admin', 'Admin'], ['operator', 'Lab'], ['viewer', 'View only']];

function roleSelect(current) {
  const sel = document.createElement('select');
  for (const [value, label] of ROLE_OPTIONS) {
    const o = document.createElement('option');
    o.value = value; o.textContent = label;
    if (value === current) o.selected = true;
    sel.append(o);
  }
  return sel;
}

async function openUsers() {
  $('#users-error').textContent = '';
  $('#nu-name').value = '';
  $('#nu-pass').value = '';
  $('#nu-role').value = 'operator';
  $('#users-dialog').showModal();
  await loadUsers();
}

async function loadUsers() {
  const tbody = $('#users-table tbody');
  tbody.replaceChildren();
  let users;
  try { users = await api('GET', '/api/users'); }
  catch (e) { $('#users-error').textContent = e.message; return; }
  for (const u of users) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    nameTd.textContent = u.username;
    tr.append(nameTd);

    const roleTd = document.createElement('td');
    const sel = roleSelect(u.role);
    sel.addEventListener('change', () => changeUserRole(u.id, sel.value));
    roleTd.append(sel);
    tr.append(roleTd);

    const actTd = document.createElement('td');
    const reset = document.createElement('button');
    reset.type = 'button'; reset.textContent = 'Reset password';
    reset.addEventListener('click', () => resetUserPassword(u.id, u.username));
    const del = document.createElement('button');
    del.type = 'button'; del.textContent = 'Delete';
    del.addEventListener('click', () => deleteUser(u.id, u.username));
    actTd.append(reset, del);
    tr.append(actTd);

    tbody.append(tr);
  }
}

async function createUser(e) {
  e.preventDefault();
  const body = {
    username: $('#nu-name').value.trim(),
    password: $('#nu-pass').value,
    role: $('#nu-role').value,
  };
  try {
    await api('POST', '/api/users', body);
    $('#nu-name').value = ''; $('#nu-pass').value = ''; $('#nu-role').value = 'operator';
    $('#users-error').textContent = '';
    await loadUsers();
  } catch (err) {
    $('#users-error').textContent = err.message;
  }
}

async function changeUserRole(id, role) {
  try { await api('PUT', `/api/users/${id}`, { role }); }
  catch (e) { alert(e.message); }
  await loadUsers(); // reflect truth (snaps select back on failure)
}

async function resetUserPassword(id, username) {
  const pw = prompt(`New password for "${username}":`);
  if (!pw) return;
  try { await api('PUT', `/api/users/${id}`, { password: pw }); alert('Password reset.'); }
  catch (e) { alert(e.message); }
}

async function deleteUser(id, username) {
  if (!confirm(`Delete user "${username}"? This cannot be undone.`)) return;
  try { await api('DELETE', `/api/users/${id}`); await loadUsers(); }
  catch (e) { alert(e.message); }
}
```

- [ ] **Step 6: Wire the events in `app.js`**

Add these two lines in the event-wiring section, next to the other header-button wirings (e.g. right after the `$('#resources-close')...` / `$('#resources-new')...` lines near line 550):

```js
$('#users-btn').addEventListener('click', openUsers);
$('#users-close').addEventListener('click', () => $('#users-dialog').close());
$('#new-user-form').addEventListener('submit', createUser);
```

- [ ] **Step 7: Verify frontend syntax**

Run: `cd incus-control && node --check public/app.js`
Expected: no output (syntax OK).

- [ ] **Step 8: Run the static test and full suite**

Run: `cd incus-control && node --test test/static.test.js && npm test`
Expected: static test PASS; full suite PASS.

- [ ] **Step 9: Commit**

```bash
cd incus-control
git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): admin Users management UI (create/delete/role/password)"
```

---

## Deployment (controller, after both tasks pass review)

Handled by the controller, not a subagent:

1. Bump `k8s/incus-control/deployment.yaml` image `:v19` → `:v20`.
2. `podman build -t 192.168.1.156:5000/incus-control:v20 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v20`
4. Commit the deployment bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v20`; `kubectl rollout status`.
6. Live-verify: admin creates a Lab user, changes group, resets password, that user logs in, delete it; confirm last-admin/self-delete guards show errors.

## Self-Review Notes

- **Spec coverage:** Task 1 covers the backend-test scope item; Task 2 covers the UI scope item (button, modal, create/change-role/reset-password/delete, label mapping) and the static-markup test. Deployment section covers the ship step.
- **Label mapping** consistent everywhere: `admin`/`operator`/`viewer` → `Admin`/`Lab`/`View only` (`ROLE_LABELS`, `ROLE_OPTIONS`, both `<select>`s).
- **No new backend/roles**, matching the confirmed decision.
- **XSS:** all row content via `textContent`; no `innerHTML` with API data.
