# Neon Ansible Control Panel — Design Spec

**Date:** 2026-07-03
**Status:** Approved design → ready for implementation plan
**Location:** `ansible-incus/` (current working directory; a Node.js app sibling to `ansible-watcher/`)

## Context

The homelab has a growing set of Ansible playbooks (`ansible/`) that today are edited by
hand and run from the command line. The goal is a self-contained web control panel — dark
background, neon-outlined buttons — that runs **on the Ansible controller machine** and lets
the operator manage and run automation from a browser: store/edit playbooks, run adhoc
commands, run playbooks on demand with live output, schedule playbook runs, keep a history of
every run, and manage the inventory.

Because the app shells out to `ansible`/`ansible-playbook`, it is **remote code execution by
design**. That single fact drives the security posture: it is a single-user/small-team homelab
tool, protected by a shared password and intended for the LAN, not the public internet.

Intended outcome: one always-on service (systemd/Docker) that replaces ad-hoc terminal work
with a clear, safe, good-looking UI.

## Non-Goals (YAGNI)

Multi-controller management, per-user RBAC/accounts, metrics dashboards, and a public-internet
deployment story are explicitly out of scope. Notifications start webhook-only (Discord-compatible);
email is a possible later addition.

## Architecture Overview

- **Backend:** Node.js + **Express**. No transpiler; plain modern JS (ES modules).
  - `ws` for WebSocket live output streaming.
  - `child_process.spawn` (argv arrays, **never** shell strings) to invoke ansible.
  - `node-cron` for the in-app scheduler.
  - `js-yaml` for playbook validation.
  - `bcrypt` for the shared-password hash; signed `httpOnly`, `SameSite=Strict` session cookie.
- **Frontend:** vanilla JS + CSS (the neon theme from the approved mockups), **no build step**.
  - **CodeMirror 5** vendored into `public/vendor/` (single JS/CSS + YAML mode — works without a bundler) for syntax highlighting.
- **Storage:** plain files on disk (transparent, git-friendly, directly usable by ansible).

### Directory layout

```
ansible-incus/
  server.js                # Express wiring, static serving, WS upgrade, /healthz
  package.json
  config.json              # runtime settings (see below) — gitignored
  config.example.json      # committed template
  auth/                    # login + session middleware
  routes/                  # playbooks, adhoc, inventory, schedules, history, config
  lib/
    runner.js              # execution engine: spawn, stream, capture, concurrency, cancel
    scheduler.js           # node-cron registration from schedules.json
    inventory.js           # INI inventory parse/serialize
    store.js               # file storage helpers
    notify.js              # webhook/Discord notifications
    validate.js            # YAML validation, name sanitization, ansible-lint invocation
  data/                    # gitignored runtime state
    playbooks/             # DEFAULT registered playbook folder (others configurable — see below)
    inventory.ini          # editable inventory (INI)
    schedules.json         # scheduled runs
    runs/                  # <runId>.log output + index.json metadata
  public/                  # index.html, app.js, styles.css, vendor/codemirror
  test/                    # node --test + supertest
  systemd/ansible-panel.service
  Dockerfile
  README.md
```

## UI (approved via mockups)

Left neon **nav** with five sections + a top bar (brand, Controller IP input, magenta **Save IP**).
Dark near-black background (`#0d0d12`) with corner cyan/magenta glow; transparent buttons with
glowing outlines that brighten on hover (cyan primary; magenta/green/red accents).

1. **Playbooks** — a **folder switcher** dropdown above the list selects which registered
   playbook folder is active; the list shows `.yml`/`.yaml` files from that folder. List (left)
   + CodeMirror editor (right) with **View** (load-into-editor), **Run now** (green), dry-run
   (`--check`) checkbox, **Lint**, Save changes, Download, Delete. Shared **Output Console**
   below with a live status badge. Registered folders (label + path) are added/removed in
   **Settings**.
2. **Adhoc** — host-pattern dropdown (fed from inventory groups) + module + args, live command
   preview, **Run**, streams to the output console.
3. **Schedules** — add form (playbook + cron expression + enabled) and a table of active
   schedules (next run, last result, disable).
4. **History** — table of every run (playbook/adhoc/scheduled) with result pill, duration,
   and **View log**.
5. **Inventory** — clickable groups (left) with host counts; editable hosts table (host /
   ansible_host / vars) with add/remove group & host and **Save inventory**.

## Playbook Folders

Playbooks can live in **multiple registered folders**, selected via a switcher in the UI.

- `config.playbookFolders`: `[{ id, label, path }]`. Ships with one default entry pointing at
  `data/playbooks/`. Users add folders in Settings (e.g. a `label: "Homelab"`, `path: "../ansible"`
  pointing at the existing `ansible/` playbooks, or any absolute path).
- On registration, a path is validated: must exist and be a directory (else `400`).
- The active folder is chosen by the switcher; the client passes the `folderId` with every
  playbook request. The server resolves `folderId → path` from config — **only registered
  folders are addressable**, and file operations are confined within the resolved folder
  (reject `/`, `..`; the final resolved path must stay inside the folder).
- Because a folder may point at real playbooks (e.g. `ansible/`), Delete/Save act on real files
  there — expected, but the UI confirms destructive actions.

## Execution Engine (`lib/runner.js`)

The heart of the app; reused by adhoc, manual playbook runs, and the scheduler.

- A **run** = `{ id, type: playbook|adhoc|scheduled, target, argv, status, startedAt, endedAt, exitCode, logPath }`.
- Spawns with `spawn(cmd, argvArray)` — arguments passed as an array so user input (host
  patterns, module args, playbook names) can never inject shell commands.
- Streams `stdout`/`stderr` line-by-line over WebSocket (tagged by `runId`) **and** appends to
  `data/runs/<id>.log`. On exit, writes metadata to `data/runs/index.json`.
- **Concurrency safety:** an in-memory map of active runs keyed by target; reject starting a
  run whose exact target is already running. Distinct targets may run concurrently.
- **Cancel:** `child.kill()` on request; run recorded as `cancelled`.
- Passes `--check` when dry-run is set; passes `--vault-password-file` when Vault is configured.

## Scheduler (`lib/scheduler.js`)

- `data/schedules.json`: `[{ id, folderId, playbook, cron, enabled, lastRun, lastResult }]`
  (a schedule references both the registered folder and the playbook, since a filename is not
  unique across folders).
- On startup and on any schedule change, (re)registers `node-cron` jobs for enabled entries.
- A firing invokes the runner with `type: scheduled`, then triggers a notification on the result.
- In-app scheduling only fires while the service runs → pair with the systemd unit for always-on.

## Inventory (`lib/inventory.js`)

- Parse/serialize a standard **INI** inventory (`data/inventory.ini`): groups → hosts with
  optional per-host vars. Round-trips cleanly (tested).
- Group names feed the Adhoc host-pattern dropdown and are shown in the Inventory editor.

## Notifications (`lib/notify.js`)

- Config: `notify.webhookUrl` (Discord-compatible) and `notify.on` = `success|failure|both`.
- After a run completes (esp. scheduled), POST a JSON summary (type, target, exit code, duration,
  link to log). Failures are the primary reason this exists.

## Security

- **Auth:** one shared password (bcrypt hash in `config.json`). `POST /login` sets a signed,
  `httpOnly`, `SameSite=Strict` session cookie. All routes except `/healthz` and `/login` sit
  behind auth middleware. `SameSite=Strict` mitigates CSRF for the cookie-authed mutating routes.
- **Binding:** `config.host` (default `0.0.0.0` for LAN use, since single-password login is
  enabled) and `config.port`. Document that it should stay on the LAN, never the public internet.
- **Command safety:** argv arrays only; sanitize playbook names (reject `/`, `..`). File access
  is restricted to **registered** playbook folders, and the resolved path must stay inside the
  selected folder (guard against symlink/`..` escapes).
- **Secrets:** never commit `config.json`, `data/inventory.ini`, `data/`, or vault files
  (`.gitignore`). Redact secrets from logs.

## Vault / Secrets (basic support)

- `config.vaultPasswordFile` path; when set, runs pass `--vault-password-file`.
- Editor detects vault-encrypted files (`$ANSIBLE_VAULT` header) and offers decrypt-to-edit
  (`ansible-vault view`) / encrypt-on-save (`ansible-vault encrypt`). Kept intentionally minimal.

## Config file (`config.json`)

```json
{
  "host": "0.0.0.0",
  "port": 8080,
  "controllerIp": "192.168.1.50",
  "passwordHash": "<bcrypt>",
  "sessionSecret": "<random>",
  "playbookFolders": [
    { "id": "default", "label": "Managed", "path": "data/playbooks" }
  ],
  "inventoryPath": "data/inventory.ini",
  "vaultPasswordFile": null,
  "notify": { "webhookUrl": null, "on": "failure" }
}
```

## API surface (Express)

| Area | Routes |
|---|---|
| Auth | `POST /login`, `POST /logout`, `GET /healthz` |
| Config | `GET/PUT /api/config` (IP, notify, vault, etc.) |
| Folders | `GET /api/folders`, `POST /api/folders`, `DELETE /api/folders/:id` (register/list/remove playbook folders; validates path is an existing directory) |
| Playbooks | `GET /api/playbooks?folderId=…`, `GET/POST/PUT/DELETE /api/playbooks/:name?folderId=…`, `GET …/:name/download?folderId=…`, `POST …/:name/lint?folderId=…` (all scoped to a registered folder) |
| Runs | `POST /api/run/playbook`, `POST /api/run/adhoc`, `POST /api/run/:id/cancel`, WS `/ws` |
| History | `GET /api/history`, `GET /api/history/:id/log` |
| Inventory | `GET/PUT /api/inventory` |
| Schedules | `GET /api/schedules`, `POST/PUT/DELETE /api/schedules/:id` |

## Error Handling

- Invalid YAML on save → `400` + neon-red banner in UI.
- Duplicate/empty/traversal name, missing file → clear errors.
- Runner: non-zero exit → run marked `failed`, surfaced in console + history + notification.
- Auth failure → `401`; unauthenticated API call → redirect to login in UI.

## Implementation Phases

1. **Skeleton + manager:** Express app, config, shared-password auth, neon UI shell +
   CodeMirror editor, **multi-folder registration + switcher**, folder-scoped playbook CRUD +
   YAML validation, `/healthz`.
2. **Execution engine:** `runner.js` + WebSocket streaming, Run-playbook, Adhoc runner,
   cancel + concurrency, run history + View-log.
3. **Inventory editor:** INI parse/serialize, groups/hosts UI, feeds adhoc/playbook targeting.
4. **Scheduler + notifications:** node-cron from `schedules.json`, result webhooks.
5. **Hardening & packaging:** ansible-lint button, Vault support, systemd unit + Dockerfile,
   README, log redaction pass.

## Testing

- Framework: Node's built-in `node --test` + `supertest`.
- Auth gating (unauth → 401), folder-scoped playbook CRUD, YAML validation.
- **Folder registration** (rejects non-existent/non-directory paths) and **confinement**:
  requests scoped to an unregistered folder, or names resolving outside the folder (`..`,
  symlink escape), are rejected.
- Inventory INI parse/serialize round-trip.
- Schedule CRUD; scheduler registers/unregisters jobs (mock `node-cron`).
- Runner with `child_process` **mocked** (never actually run ansible in tests): concurrency
  lock, cancel, history record, exit-code handling.
- Notify payload with `fetch` mocked.
- Manual smoke test: start service, log in, save IP, create/run a playbook, run an adhoc
  command, add a schedule, edit inventory, view a run log.

## Verification (end-to-end)

1. `cd ansible-incus && npm install && npm test` — all tests pass.
2. `npm start` (or the systemd unit) → browser to `http://<controller>:8080`, log in.
3. In Settings, register a second playbook folder pointing at the existing `ansible/` directory;
   use the switcher to see its `.yml` files. Save controller IP; create a playbook, **Lint** it,
   **Run now**, watch live output; confirm it appears in **History** with the correct exit code.
4. Run an adhoc `ping` against a group; add a schedule and confirm it fires (short cron);
   trigger a failure and confirm the webhook notification.
5. Edit inventory, save, confirm groups appear in the Adhoc dropdown.
