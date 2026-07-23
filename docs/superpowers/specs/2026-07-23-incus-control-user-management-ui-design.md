# Incus Control — User Management UI Design

**Date:** 2026-07-23
**Status:** Approved

## Goal

Give admins a UI to create/delete user accounts and assign them to one of three
capability groups, driving the **already-existing** `/api/users` backend. No new
backend, no new roles.

## Background

The user asked for three "groups":

- **Admin** — full capability in the control panel and on Incus servers.
- **Lab** — create, delete, and run containers, VMs, and OCI containers.
- **View only** — can view the panel but cannot interact.

These map 1:1 onto the three roles the app already enforces everywhere
(`ROLE_RANK = { viewer: 1, operator: 2, admin: 3 }`):

| Group label (UI) | Internal role | Capabilities (already enforced) |
|---|---|---|
| **Admin** | `admin` | Everything: panel, servers, users, resources, all instance ops |
| **Lab** | `operator` | Start/stop/restart, create/delete containers·VMs·OCI, snapshots, console |
| **View only** | `viewer` | Read-only; blocked from every mutation server-side |

Decision (confirmed with user): **keep the internal role names** and present them
with friendly labels in the UI only. No rename of `operator`/`viewer` — that would
churn `ROLE_RANK`, every `requireRole()` call, and the test suite for a cosmetic gain.

The backend is complete and already mounted (`routes/users.js`, admin-gated):

- `GET /api/users` → list `{ id, username, role, createdAt }` (passwordHash stripped)
- `POST /api/users` `{ username, password, role }` → 201; `400` invalid username/role or
  missing password; `409` username exists
- `PUT /api/users/:id` `{ role?, password? }` → 200; `400` invalid role or
  "cannot demote the last admin"; `404` not found
- `DELETE /api/users/:id` → 200; `400` "cannot delete yourself" / "cannot delete the
  last admin"; `404` not found

The only gaps: this API has **no test in this app** (verbatim Phase-1 port), and there
is **no UI** for it.

## Scope

**In:**
1. A backend coverage test for `/api/users` (create, list, change-role, reset-password,
   delete, plus the guard/authorization behaviors).
2. An admin-only **Users** UI: a header button → modal that lists users and supports
   create, change-group, reset-password, and delete — all against the existing API.

**Out (YAGNI):** self-service password change (no `/me` UI exists), per-user server
scoping, email/2FA, audit log, new roles or a custom permissions system.

## Design

### Backend

No source changes. Add `test/users-api.test.js` using the existing
`test/_agent.js` harness (`makeApp`, `loggedInAgent`), covering:

- admin creates a user (201), duplicate username → 409, invalid role → 400,
  missing password → 400, invalid username → 400
- admin lists users; response never includes `passwordHash`
- admin changes a user's role (200); demoting the last admin → 400
- admin resets a user's password (`PUT { password }` → 200) and the user can then
  log in with the new password
- admin deletes a user (200); deleting self → 400; deleting the last admin → 400
- a non-admin (operator and viewer) is forbidden (403) from every `/api/users` route

### Frontend

**Role/label mapping** (single source of truth in `app.js`):

```js
const ROLE_LABELS = { admin: 'Admin', operator: 'Lab', viewer: 'View only' };
const ROLE_OPTIONS = [['admin', 'Admin'], ['operator', 'Lab'], ['viewer', 'View only']];
```

**Header button** (admin-only, cosmetic gate via existing `.admin-only` CSS; server
enforces): a `Users` button placed with the other admin controls.

**`#users-dialog`** modal (same structure as `#resources-dialog`):

- Header: `Users` title + Close button.
- **New-user form** (`#new-user-form`): `username` text input, `password` password
  input, a **Group** `<select>` (`ROLE_OPTIONS`, default `operator`/Lab), Create
  button, and an inline `#users-error` line.
- **Users table** (`#users-table`): columns **Username**, **Group**, **Actions**.
  - Group cell: a per-row `<select>` seeded from `ROLE_OPTIONS` with the user's current
    role selected; `change` → `PUT /api/users/:id { role }`, then reload.
  - Actions cell: **Reset password** (`prompt()` for new password → `PUT { password }`)
    and **Delete** (`confirm()` → `DELETE`).
- All rows built with `document.createElement` + `textContent` (XSS-safe), matching the
  app's existing DOM style. No `innerHTML` with user data.

**Behavior:**
- `openUsers()`: guard is implicit (button is admin-only). `showModal()`, clear form and
  error, then `loadUsers()`.
- `loadUsers()`: `GET /api/users`, rebuild tbody. On error, show message in
  `#users-error`.
- Backend guard errors (last-admin, self-delete, duplicate) surface via the existing
  `api()` helper's thrown `Error(json.error)` → shown inline (`#users-error`) for create,
  and via `alert()` for row actions (matches the resources pattern). On a failed
  role change, reload so the select snaps back to the true value.

### Error handling

Server is authoritative for every guard; the UI only reflects returned errors. No
client-side role logic beyond label mapping. The `.admin-only` button hiding is
cosmetic — a non-admin who forces the calls still gets 403.

### Testing

- `test/users-api.test.js` as above (backend coverage).
- A static assertion in the existing static/markup test that `index.html` contains
  `id="users-dialog"` and the `Users` button (mirrors how other dialogs are checked).
- Live verification after deploy: log in as admin, create a Lab user, change its group,
  reset its password, log in as that user, delete it; confirm the last-admin and
  self-delete guards show errors.

## Deployment

Ships as image `:v20` via the established flow (podman build/push to in-cluster
registry, bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync,
rollout verify).
