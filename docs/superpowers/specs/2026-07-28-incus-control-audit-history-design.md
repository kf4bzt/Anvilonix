# Incus Control — Audit / Event History (design)

Date: 2026-07-28
Status: Approved (brainstorming). First sub-project of Roadmap **Milestone 3 — Infrastructure Management (v0.4)**.

## Problem

`incus-control` mutates real infrastructure (instances, snapshots, config, resources,
users, server registry) but keeps no persistent record of who did what. A backend
audit store already exists — `operationalStore.appendAudit()` / `listAudit()` and an
admin `GET /api/operations/audit` — but `appendAudit` is called in exactly one place
(recommendation status changes), and there is no UI to view the log. This sub-project
makes every mutation auditable and adds an admin viewer.

## Goals

- Record every mutating request (who, what, on which server, success/failure, when)
  with no per-route wiring to forget.
- Capture failed/forbidden attempts and authentication events (login/logout).
- Never record secrets (no request bodies → no passwords).
- Give admins a filterable audit-history view.

## Non-goals

- No changes to the three already-complete Milestone 3 items (storage/network/profile
  management). No image cleanup, multi-server overview, or bulk actions — those are
  the other three M3 sub-projects, each with its own spec.
- No tamper-proofing / external log shipping / signing (homelab scope).
- No per-field before/after diffing — action + resource + outcome is the granularity.

## Decisions (from brainstorming)

1. **Capture = one generic middleware**, not per-route calls. Records all mutating
   requests at `res.on('finish')`.
2. **Scope** = mutating `/api` requests **plus** `/login` and `/logout`; **includes
   failures/forbidden** (4xx/5xx) and **failed logins** (attempted username).
3. **Viewer** = a dedicated **admin-only Audit center** with type/user/outcome filters.

## Architecture

### Backend — pure classifier (`lib/auditLog.js`, no I/O, unit-tested)

- `MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])`.
- `isAuditable(method, path)` → true when `MUTATING_METHODS.has(method)` **and**
  (`path` starts with `/api/` **or** `path` is `/login` or `/logout`). GETs and other
  paths → false.
- `classifyAudit(method, path)` → `{ type, action, resource, serverId }` via an ordered
  table of `{ method, regex }` → `{ type, action, resource: <capture>, serverId: <capture> }`.
  Representative rows (regex on the path without query string):
  - `POST /login` → `{ type:'auth', action:'auth.login' }`
  - `POST /logout` → `{ type:'auth', action:'auth.logout' }`
  - `POST   /api/servers` → `{ type:'server', action:'server.add' }`
  - `PUT|DELETE /api/servers/:id` (registry) → `server.update` / `server.remove`
  - `POST /api/users` / `PUT /api/users/:id` / `DELETE /api/users/:id` →
    `type:'user', action:'user.create' | 'user.update' | 'user.delete'`, `resource=:id`
  - `POST .../instances` → `instance.create`; `DELETE .../instances/:name` →
    `instance.delete`; `POST .../instances/:name/action` → `instance.action`;
    `PUT .../instances/:name/config` → `instance.config`;
    `.../ports`,`.../nics`,`.../profiles` → `instance.ports|nics|profiles`
    (`type:'instance'`, `resource=:name`, `serverId=:id`)
  - `.../instances/:name/snapshots…` and restore → `type:'snapshot'`,
    `action:'snapshot.create|delete|restore'`, `resource=:name`
  - `POST|PUT|DELETE /api/servers/:id/(profiles|networks|storage-pools)/…` →
    `type:'resource', action:'resource.<kind>.<create|update|delete>'`
  - `PUT /api/operations/recommendations/:key` → `type:'recommendation',
    action:'recommendation.update'`
  - **Fallback** (no row matches): `{ type:'api', action: \`${method} ${path}\` }` — so a
    future route is coarsely logged, never silently dropped.
- `buildAuditEntry(req, res, actor, classification)` → the complete entry, spreading
  the `classification` (`{ type, action, resource, serverId }`) together with
  `{ path: req.path, method: req.method, status: res.statusCode,
  outcome: res.statusCode < 400 ? 'success' : 'failure', username: actor,
  role: req.session?.role ?? null }`. `path` is `req.path` (no query string) to keep
  it query-free and consistent with the classifier. **Never reads `req.body`.**
- `auditActor(req)` → `req.session?.username` ?? (login path: `req.body?.username`
  as the *attempted* username) ?? `'anonymous'`. This is the only place `req.body` is
  touched, and only for the username field on `/login` — never a password.

### Backend — middleware wiring (`server.js`)

Register **once**, immediately after the session middleware block (so `req.session`
is populated) and **before** `authRoutes` / route mounts (so the `finish` listener is
attached before any handler responds):

```js
app.use((req, res, next) => {
  if (!isAuditable(req.method, req.path)) return next();
  res.on('finish', () => {
    const classification = classifyAudit(req.method, req.path);
    operationalStore.appendAudit(buildAuditEntry(req, res, auditActor(req), classification));
  });
  next();
});
```

Fire-and-forget in `finish`: the response is already sent, so no user-facing latency;
writes ride the existing serialized `operationalStore` queue (poisoning-fix in place).
Errors from `appendAudit` are swallowed (a logging failure must not crash the request
lifecycle) but not silent in the store's own error path.

**Remove** the now-redundant explicit `appendAudit` call in `routes/operations.js`
(the middleware covers `PUT /api/operations/recommendations/:key`), so recommendation
changes aren't double-logged.

### Backend — outcome filter (`lib/operationalStore.js` + `routes/operations.js`)

- Extend `listAudit({ limit, type, username, outcome })` to also filter on `outcome`
  when provided (`'success'`/`'failure'`).
- `GET /api/operations/audit` (already admin-gated) passes `req.query.outcome` through.

### Frontend — admin Audit center (`public/index.html` + `public/app.js`)

- Admin-only nav entry **Audit** (`.admin-only`) → `openCenter('audit')` (or a dedicated
  `renderAuditCenter()`), following the existing center pattern.
- Center content: a filter row — **type** `<select>`, **user** `<input>`/select,
  **outcome** `<select>` (any/success/failure), **Refresh** — and a full-width table:
  **Time · User · Role · Action · Resource · Result** (result shows status; failures
  visually flagged). Fetches `GET /api/operations/audit?type=&username=&outcome=&limit=`.
- All cells built with `textContent` / DOM APIs (XSS-safe). Admin-gated in the UI; the
  API also 403s non-admins.

## Data flow

```
any mutation (or /login,/logout)
  → route handler responds
  → res 'finish' → classifyAudit + buildAuditEntry → operationalStore.appendAudit
Admin opens Audit center
  → GET /api/operations/audit?type&username&outcome&limit (admin)
  → listAudit filters → table
```

## Error handling / security

- `appendAudit` failure never affects the user request (fire-and-forget post-response).
- Bodies are never logged → no password capture on `/login` or `/api/users`.
- Viewer is admin-only (nav `.admin-only` + API `requireRole('admin')`).
- Unauthenticated mutation attempts (401) log `username:'anonymous'`.

## Testing (TDD)

- **`test/auditLog.test.js`** (pure): `isAuditable` include/exclude (GET excluded, `/login`
  included, `/api` POST included, non-api POST excluded); `classifyAudit` for a
  representative row per type + the fallback; `buildAuditEntry` outcome/status/username/
  role mapping and that it does not read `req.body` beyond the login-username actor path.
- **`test/audit-api.test.js`** (supertest, real temp operationalStore): a successful
  mutation (e.g. add server) → logged `success`; a viewer's forbidden action → logged
  `failure`/403; a failed login → logged with the attempted username and no password;
  a GET is **not** logged; `GET /api/operations/audit` as admin returns them and
  supports `outcome`/`type`/`username` filters; non-admin → 403.
  - **Prerequisite:** extend `test/_agent.js` `makeApp` to thread an
    `operationalDataPath` under its temp dir (currently it isn't passed, so the store
    would use the app's real `data/operations.json`). `createApp` already accepts
    `operationalDataPath`.
- **Audit-center UI test** (markup/wiring): the Audit nav entry (`.admin-only`), the
  center ids/filters, and `openCenter('audit')` (or `renderAuditCenter`) present in
  `index.html`/`app.js`.

## Files

- **New:** `lib/auditLog.js`, `test/auditLog.test.js`, `test/audit-api.test.js`, an
  audit-center UI test file.
- **Modified:** `server.js` (middleware), `lib/operationalStore.js` (outcome filter),
  `routes/operations.js` (pass outcome; drop redundant `appendAudit`), `test/_agent.js`
  (thread `operationalDataPath`), `public/index.html` + `public/app.js` (Audit center),
  `CHANGELOG.md`, `ROADMAP.md` (note audit delivered; Milestone 3 stays in-progress —
  image cleanup, multi-server overview, bulk actions remain).

## Delivery

Runtime change → build/push `:v32` + bump `k8s/incus-control/deployment.yaml`, same
GitOps path as `:v31`. Separate, user-gated step, flagged at the end.
