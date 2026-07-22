# Incus Control — Design Spec

**Date:** 2026-07-22
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (new app in this homelab monorepo)
**Related:** `ansible-incus/` (Ansible playbook hosting — deliberately separate), `INCUS_OVERVIEW.md`

## Context

The homelab runs an Incus server (recently rebuilt from scratch) for system containers and VMs.
Today the only web tooling that touches Incus is `ansible-incus/`, which is an **Ansible control
panel** — it hosts and runs playbooks against *any* Linux host, Incus servers included. It manages
playbooks; it does **not** talk to the Incus API, and it is not an Incus operations tool.

This project is a **dedicated control panel for the Incus server(s)** — a first-class operations
surface that talks **directly to the Incus REST API**. Incus already ships an official web UI
(`incus-ui`) that does generic instance/network/storage CRUD; this app is not a rebuild of it. It
earns its place by matching the homelab's house conventions (neon dark UI, `admin`/`operator`/
`viewer` roles, WebSocket streaming), aggregating **multiple servers in one pane**, and deploying
the same GitLab + ArgoCD way every other homelab app does.

The server is a **single Incus host today**, but the design treats "which Incus endpoint" as a
**registry** from day one so that adding a second server — or pointing at a clustered API — later is
a new row, not a rewrite.

**Security posture:** the app holds a TLS client certificate that grants full remote control of the
Incus server. That credential lives only in a Kubernetes Secret, never in git. Roles gate *what* a
user can do; they do not reduce the trust placed in the app's credential.

## Goals

- Operate one or more Incus servers directly over the Incus REST API (mTLS), from a single web UI.
- Reuse the homelab house stack and the proven multi-user/roles auth from `ansible-incus/`.
- Ship incrementally in independently testable phases; all four v1 capability areas land in the
  project.
- Deploy as a folder in this GitLab monorepo, synced to Talos by ArgoCD, exactly like the other apps.

## Non-Goals (v1)

- Replacing or wrapping the official `incus-ui`.
- Managing Incus **clustering operations** (joining/removing cluster members). The registry can
  *point at* a cluster's API, but cluster membership management is out of scope for v1.
- A Prometheus/Grafana metrics stack. Phase 4 reads instance/host state directly from the API; the
  `/1.0/metrics` Prometheus endpoint is a possible later add, not v1.
- Managing the Incus server OS itself (that is `ansible-incus/`'s job).

## Architecture

- **App:** Node.js/Express, ESM, **no build step**. Neon dark UI. Runs as a single pod in namespace
  `incus-control`, backed by a PVC-mounted `data/` directory. Mirrors `ansible-incus/` structure
  (`server.js`, `lib/`, `routes/`, `auth/`, `public/`, `bin/init.js`, `systemd/`, `test/`).

- **Incus connection — `lib/incusClient.js`:** a thin wrapper over Node's built-in `https` using an
  **mTLS agent**. The client **cert + key** come from a mounted Kubernetes Secret (never in git).
  Because an Incus server presents a **self-signed** TLS cert, the client pins each server's expected
  **cert fingerprint** (stored in the registry) and verifies against it rather than a public CA.
  The wrapper exposes typed helpers over `GET/POST/PUT/DELETE https://<host>:8443/1.0/...` and
  handles Incus's **async operations model**: mutating calls (create/delete/restore) return an
  *operation*, which the client awaits (`/1.0/operations/<id>/wait`) before reporting success.

- **Server registry — `data/servers.json`:** a list of
  `{ id, name, apiUrl, fingerprint, createdBy }`. One entry today. **Admin-only** CRUD via
  `routes/servers.js`. Every Incus-touching request is scoped to a selected server id.

- **Live data — `lib/incusEvents.js`:** subscribes to each server's `/1.0/events` WebSocket and
  pushes instance state changes to the browser through the **existing WS ticket/hub** mechanism
  (`lib/wsTickets.js`, `lib/wsHub.js`) ported from `ansible-incus/`.

- **Auth — ported from `ansible-incus/`:** `lib/userStore.js` (bcrypt users in `data/users.json`),
  `auth/auth.js` (`ROLE_RANK`, `requireRole(min)`), cookie sessions `{ userId, username, role }`,
  `bin/init.js` to seed the first admin. Roles: **admin > operator > viewer**.

### Component boundaries

| Unit | Responsibility | Depends on |
|---|---|---|
| `lib/incusClient.js` | One server's REST calls + operation-awaiting over mTLS | Node `https`, cert from Secret, registry entry |
| `lib/incusEvents.js` | Per-server `/1.0/events` subscription → hub broadcast | `incusClient` connection info, `wsHub` |
| `lib/serverStore.js` | CRUD + persistence of `data/servers.json` | filesystem |
| `routes/servers.js` | Admin server-registry HTTP API | `serverStore`, `requireRole('admin')` |
| `routes/instances.js` | Instance list/lifecycle/create HTTP API | injected `incusClient`, `requireRole` |
| `routes/console.js` | exec WebSocket bridge (Phase 2) | `incusClient`, `wsHub`, `wsTickets` |
| `routes/snapshots.js` | Snapshot/backup HTTP API + policies (Phase 3) | `incusClient`, `scheduler`, `notify` |
| `routes/health.js` | Read-only state/resource views (Phase 4) | `incusClient`, `incusEvents` |
| ported auth/WS/scheduler libs | Accounts, roles, WS streaming, cron, notify | (as in `ansible-incus/`) |

**Testability seam:** routes receive `incusClient` via injection (the same pattern used to inject
`spawn` into the Ansible panel's runner), so route logic is unit-testable against a **fake Incus**
without a live server.

## Phases

All four v1 capability areas ship in this project; phases are sequenced so each is independently
shippable and testable.

### Phase 1 — Foundation + Instance lifecycle
- Ported auth (users/roles), cookie sessions, `bin/init.js` first-admin seed.
- `serverStore` + admin server-registry CRUD (`routes/servers.js`).
- `lib/incusClient.js` (mTLS, operation-awaiting) with injection seam.
- Instance **list** across registered server(s); **start / stop / restart / delete**.
- **Create-from-image wizard**: distro/image, profile, CPU/RAM/disk, target server.
- Destructive ops (delete) gated to `operator`+ with confirmation; all mutating routes
  `requireRole`-gated server-side.
- Neon UI shell: login, server switcher, instances table + actions, create wizard.

### Phase 2 — Web console & live logs
- Browser terminal via `/1.0/instances/<n>/exec`, streamed through the WS hub using single-use
  tickets; **vendored xterm.js** (static file, no build step — same approach as CodeMirror in the
  Ansible panel).
- Instance log/console output tail.

### Phase 3 — Snapshots & backups
- On-demand snapshot create/restore/delete per instance.
- **Scheduled** snapshots via ported `node-cron` scheduler + `data/` policy store; **retention**
  policies (keep N / max age).
- Optional instance **export/backup** download.
- Webhook `notify` (ported) on snapshot job outcomes.

### Phase 4 — Health & resources
- Live per-instance and per-host **CPU / memory / disk** from `/1.0/instances/<n>/state` (+ host
  `/1.0/resources`), refreshed via `incusEvents`.
- **Read-only** views of networks, storage pools, profiles, and images.

## Security & Testing

- **Credential:** mTLS client cert+key in a Kubernetes Secret, mounted read-only; never committed.
  Server cert **fingerprint pinned** per registry entry.
- **Authorization:** every mutating/exec route is `requireRole`-gated **server-side**; frontend
  role-based hiding is cosmetic only (same posture as `ansible-incus/`).
- **Input validation:** instance/server identifiers validated before use in API paths; all Incus
  interaction is structured REST (no shell), so no command-injection surface.
- **Testing:** `node --test` + `supertest`; routes tested against an injected fake `incusClient`.
  Final **live-verification against the rebuilt Incus server** before calling a phase done, including
  a role matrix (viewer read-only, operator can operate, admin can manage the registry).

## Deployment

- **Repo layout (monorepo, already on GitLab `gitlab.timsseclab.com/kf4bzt/homelab.git`):**
  - `incus-control/` — app source.
  - `k8s/incus-control/` — `namespace / configmap / pvc / deployment / service / kustomization`
    **plus a `Secret`** for the mTLS client cert.
  - one `Application` block in `argocd/applications.yaml` (`path: k8s/incus-control`,
    `targetRevision: main`, auto-sync + prune + selfHeal, `CreateNamespace=true`).
  - one line added to root `k8s/kustomization.yaml`.
- **Image:** thin `Dockerfile` (Node only — no ansible), pushed to the in-cluster registry; bump an
  explicit image tag on each change (never rely on `:latest` — known containerd cache gotcha).
- **`dataDir`:** relative `./data` so it resolves to the PVC mount (same fix applied to the other
  apps).

### Prerequisite on the Incus host (one-time, fresh rebuild)
- Expose the API: `incus config set core.https_address :8443`.
- Trust the panel's client cert: `incus config trust add` (or add the cert file), then record the
  server's cert **fingerprint** in the registry entry.

## Open Questions / Follow-ups

- Exact image name/tag scheme and in-cluster registry path (follow the `homepage-bookmarks` /
  `ansible-incus` precedent).
- Whether Phase 3 export/backup download is worth the storage/streaming complexity in a homelab, or
  should be deferred.
- Cert rotation workflow (regenerate client cert + re-trust) — document, low urgency for v1.
