# Neon Ansible Control Panel — Multi-User Accounts (Roles) Design Spec

**Date:** 2026-07-06
**Status:** Approved design → ready for implementation plan
**App:** `ansible-incus/` (extends the shipped single-shared-password app)
**Base spec:** `docs/superpowers/specs/2026-07-03-neon-ansible-control-panel-design.md`

## Context

The app currently authenticates with a **single shared password** (`config.passwordHash`) and a bare
session `authed` flag; every `/api/*` route sits behind one `requireAuth` gate. That's fine for a
single operator but can't support a few trusted friends sharing one instance: there's no per-person
login, no accountability for who ran what, and no way to limit what a given person can do.

This change adds **individual accounts with three roles** (admin / operator / viewer) on a **shared
workspace** (everyone uses the same folders, playbooks, inventory, schedules, and run history — roles
gate *what* they can do, not *what they see* of the shared state). Runs and schedules become
attributable to the user who launched/created them.

**Security note (unchanged posture):** this is still remote-code-execution by design. Roles reduce
blast radius but do not make it internet-safe — it stays LAN-only / behind a VPN. More accounts = more
attack surface; treat account creation as a trust decision.

## Non-Goals (YAGNI)

Per-user *private* workspaces / data isolation, fine-grained per-user permission flags, OAuth/SSO,
email/password-reset flows, and account self-registration are out of scope. The live run view stays
**shared** (all connected clients see the same stream — expected for a shared workspace).

## Auth & Data Model

- **`data/users.json`** — a new file-backed `userStore` (same pattern as `runStore`/`scheduleStore`,
  with atomic writes). Each entry: `{ id, username, passwordHash, role, createdAt }` where `role` is
  `'admin' | 'operator' | 'viewer'`. Usernames are unique (case-insensitive), non-empty, and matched
  against a simple charset (`[A-Za-z0-9._-]`). Gitignored under `data/`.
- **Login** becomes `POST /login { username, password }`: look up the user (case-insensitive), verify
  bcrypt, and set the session to `{ userId, username, role }` (replacing the bare `authed` flag).
  Unknown user or bad password → `401` with a generic message (no user-enumeration hint).
- **`requireAuth`** (any valid session) is unchanged in placement. A new **`requireRole(minRole)`**
  middleware enforces rank where `admin(3) > operator(2) > viewer(1)`; insufficient rank → `403`.
- **`config.passwordHash`** is no longer a login credential; it is read only once, by the migration.
- Session remains a signed, `httpOnly`, `SameSite=Strict` cookie keyed from `config.sessionSecret`.

## Permission Matrix

| Capability | Viewer | Operator | Admin |
|---|:--:|:--:|:--:|
| Browse playbooks/folders; watch live runs; view history & logs; view inventory & schedules; `GET /api/config` (secret-stripped); `GET /api/ws-ticket` | ✅ | ✅ | ✅ |
| Run playbooks & adhoc; cancel; **lint** | — | ✅ | ✅ |
| Create/edit/delete playbooks; edit inventory (`PUT /api/inventory`); manage schedules (POST/PUT/DELETE) | — | ✅ | ✅ |
| **Vault** decrypt/encrypt (reveals secrets) | — | ✅ | ✅ |
| Manage playbook **folders** (POST/DELETE `/api/folders`); edit **config** (`PUT /api/config`) | — | — | ✅ |
| Manage **users** (`/api/users` CRUD, set role, reset password) | — | — | ✅ |
| Change **own** password (`PUT /api/me/password`) | ✅ | ✅ | ✅ |

**Read vs. write split:** the existing routers mix read and write verbs, so guards are applied
**per handler by HTTP method**, not per router mount. Concretely: `GET` endpoints keep `requireAuth`
(viewer-and-up); run/cancel/lint and playbook/inventory/schedule writes require `operator`; folder
management, `PUT /api/config`, and all `/api/users` require `admin`.

**Attribution:** `runner.start` accepts a `user` (username); the run record and `data/runs/index.json`
gain a `user` field, shown in History. Schedules gain a `createdBy` field (set on `POST`), shown in
the Schedules table. Notifications already summarize the run; the payload gains the username.

## API Surface (new / changed)

| Method | Route | Min role | Notes |
|---|---|---|---|
| POST | `/login` | (public) | `{username,password}` → sets session |
| GET | `/api/me` | viewer | `{ username, role }` for the current session (UI adapts to it) |
| PUT | `/api/me/password` | viewer | `{ currentPassword, newPassword }` — change own password |
| GET | `/api/users` | admin | list users (no hashes) |
| POST | `/api/users` | admin | `{ username, password, role }` → 201 (409 on duplicate) |
| PUT | `/api/users/:id` | admin | `{ role?, password? }` (can't demote/delete the last admin) |
| DELETE | `/api/users/:id` | admin | (can't delete the last admin or yourself) |

Every existing `/api/*` handler gains the matrix's `requireRole` where it writes/executes. Guarding is
enforced **server-side**; the UI mirroring below is UX only.

## UI

- **Login** gains a **username** field (alongside password).
- **`GET /api/me`** is fetched in `boot()`; the frontend **hides or disables** controls a role can't
  use — e.g. a Viewer sees no Run / Save / Delete / New / schedule-add / user-management controls; an
  Operator sees no Users panel, folder add/remove, or config save. (Server guards are the real
  enforcement.)
- **Settings → Users** (admin-only): a table of users (username, role, created) with add-user
  (username + password + role), set-role, reset-password, and delete. Plus a **"Change my password"**
  control available to everyone.
- **History** shows the **user** column; **Schedules** shows **created by**.

## Migration & Bootstrap

- **On startup**: if `userStore` is empty **and** a legacy `config.passwordHash` is present → seed one
  `admin` user (username `admin`) reusing that hash, then continue. The operator's current password
  keeps working, now as `admin`. (The migration runs once; subsequently `users.json` is authoritative.)
- **`npm run init`** becomes "create the first admin": prompts for a username + password, writes an
  `admin` user (and a `sessionSecret` if absent). Safe to run on a fresh install.
- **Empty users + no legacy hash**: `/login` returns a clear "no accounts — run `npm run init`" error;
  `/healthz` and static assets still serve.

## Error Handling

- Bad login → `401` (generic). Insufficient role → `403 { error: 'forbidden' }`.
- Duplicate username → `409`; invalid username/role/empty password → `400`.
- Guardrails: cannot delete or demote the **last admin**; cannot delete **yourself**; changing own
  password requires the correct `currentPassword`.
- All new async handlers use `asyncHandler`; failures surface via the existing terminal error handler.

## Testing

- **`userStore`**: create/list/get/update/remove, unique-username, atomic writes (temp→rename).
- **`requireRole`**: rank ordering; 403 below threshold; admin passes all.
- **Auth**: login-by-username (case-insensitive), bad-password 401, generic message; `GET /api/me`.
- **Authorization (the core)**: with logged-in agents at each role — viewer blocked from run/edit/vault
  (403) but allowed GETs + ws-ticket; operator allowed run/edit/vault but blocked from
  users/config/folders (403); admin allowed everything.
- **User management**: create/dup(409)/role-change/delete; last-admin and self-delete guards; self
  password change (right/wrong current password).
- **Migration**: empty users + legacy `passwordHash` → an `admin` user is seeded and can log in.
- **Attribution**: a run records the launching user; a schedule records `createdBy`.
- All via the existing injected-fake harness (temp config/users paths, fake spawn/cron/fetch).

## Implementation Phasing (for the plan)

1. **Auth core** — `userStore`, `requireRole`, login-by-username, session shape, `GET /api/me`,
   `PUT /api/me/password`; migration + `init` rewrite. (App still works; everyone who logs in is
   effectively unrestricted until step 2 adds guards — so land 1+2 together before merge.)
2. **Per-route authorization** — apply the matrix's `requireRole` to every existing handler; add the
   attribution fields (`user` on runs, `createdBy` on schedules).
3. **User management API** — `routes/users.js` CRUD with the guardrails.
4. **Frontend** — username login, role-driven show/hide, Users panel, change-password, History/Schedules
   attribution columns.
5. **Docs** — README (accounts, roles, `init`, migration) + update `ARCHITECTURE.md` (auth section +
   the matrix).

## Verification (end-to-end)

Migrate the existing install (log in with the current password as `admin`); create an `operator` and a
`viewer`; confirm the viewer can watch a run but gets no Run/Save buttons and a `403` if they call the
API directly; confirm the operator can run and edit but can't open Users or save config; confirm admin
can manage users; confirm the last-admin/self-delete guards; change a password and re-log-in.
