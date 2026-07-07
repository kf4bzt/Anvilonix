# Neon Ansible Control Panel — Architecture

A multi-user, LAN-facing web control panel for Ansible: manage playbooks, run them (and adhoc
commands) with live output, edit inventory, schedule runs, get webhook notifications, lint, and work
with Vault-encrypted files. It runs **on the Ansible controller** and shells out to the local
`ansible` / `ansible-playbook` / `ansible-lint` / `ansible-vault` binaries.

> **Threat model:** this is a homelab tool protected by per-user accounts with role enforcement,
> intended for the LAN. It is remote-code-execution *by design* (it runs Ansible on your hosts). Keep
> it off the public internet. See [Security model](#security-model).

For setup and day-to-day usage, see [`README.md`](README.md). This document is the design reference.

---

## System at a glance

```mermaid
flowchart TB
  subgraph Browser["Browser — public/ (no build step)"]
    UI["Neon UI + CodeMirror editor"]
    WSC["WebSocket client"]
  end

  subgraph App["Node.js / Express — server.js"]
    GATE["cookie-session + requireAuth + requireRole<br/>(all /api/* gated; role enforced per handler)"]
    ROUTES["routes/<br/>auth · me · users · config · folders · playbooks · runs<br/>inventory · schedules · lint · vault"]
    RUN["runner<br/>spawn + stream + concurrency + cancel"]
    RS["runStore<br/>history + logs"]
    SCH["scheduler (node-cron)<br/>+ scheduleStore"]
    NOT["notifier"]
    HUB["wsHub"]
    TIK["wsTickets"]
  end

  subgraph Ext["External (local CLIs / network)"]
    ANS["ansible-playbook / ansible<br/>ansible-lint / ansible-vault"]
    HOOK["webhook (Discord-compatible)"]
  end

  subgraph Disk["config.json + data/ (gitignored)"]
    PB["playbooks/*.yml"]
    LOGS["runs/*.log + index.json"]
    SJ["schedules.json"]
    INV["inventory.ini"]
    USR["users.json"]
  end

  UI -->|"HTTP + session cookie"| GATE
  GATE --> ROUTES
  ROUTES -->|"start run"| RUN
  SCH -->|"cron fire"| RUN
  RUN -->|"spawn (argv arrays)"| ANS
  RUN -->|"append (ordered)"| LOGS
  RUN -->|"line / status events"| HUB
  RUN -->|"line / status events"| NOT
  NOT -->|"POST (fetch)"| HOOK
  HUB -->|"stream (ticket-authed)"| WSC
  WSC -.->|"GET /api/ws-ticket"| TIK
  ROUTES <--> PB
  ROUTES <--> INV
  RS <--> LOGS
  SCH <--> SJ
```

*The browser talks to Express over a session-cookie–authed HTTP API; runs are spawned as argv arrays to
the local Ansible CLIs; their output is appended (in order) to per-run logs and fanned out as events to
the WebSocket hub (live browser output, ticket-authed) and the notifier (webhook). The scheduler drives
the same runner on a cron tick. All state is plain files under `data/` + `config.json`.*

---

## Design principles

- **Plain Node.js + Express, no build step.** ES modules throughout; the frontend is hand-written
  HTML/CSS/JS served statically, with CodeMirror 5 vendored under `public/vendor/`.
- **Files on disk, not a database.** Playbooks are real `.yml` files; config, run logs, schedules, and
  inventory are plain files. Transparent, git-friendly, and directly usable by Ansible.
- **Small, single-responsibility modules.** Pure logic in `lib/`, thin HTTP glue in `routes/`,
  composition in `server.js`.
- **Injected side-effects for testability.** Everything that touches the outside world — process spawn,
  cron, HTTP fetch, and the on-disk paths — is injected into `createApp(...)`, so the entire suite runs
  with fakes: **no real Ansible, network, or timers in tests.**
- **Security is centralized and reused.** One auth gate (`requireAuth`/`requireRole`), one
  path-confinement function, one argv-only command convention.

---

## Module map

```
ansible-incus/
  server.js              # createApp(deps) — composition root + HTTP/WS entry point
  auth/
    auth.js              # requireAuth / requireRole / hashPassword / verifyPassword
  lib/                   # pure logic + side-effect seams (no Express here)
    config.js            # defaultConfig / loadConfig / saveConfig
    userStore.js         # createUserStore — per-user accounts CRUD (data/users.json); ROLE_RANK; seedAdminFromLegacy
    folders.js           # registered playbook folders + resolveInFolder (path confinement)
    validate.js          # sanitizeName + isValidYaml
    playbookRunSpec.js   # resolvePlaybookPath + playbookRunSpec (shared run/lint/vault path logic)
    command.js           # playbookCommand / adhocCommand — argv builders (injection-safe)
    capture.js           # captureCommand(cmd,args,{spawn}) → {code,stdout,stderr}
    lineSplitter.js      # chunk stream → whole lines
    runner.js            # createRunner — spawn + stream + concurrency guard + cancel
    runStore.js          # run history + per-run logs (data/runs/), ordered + atomic writes
    wsTickets.js         # single-use, TTL tickets for WebSocket auth
    wsHub.js             # attachWebSocket — forward runner events to WS clients
    inventory.js         # line-preserving INI parse/serialize (lossless)
    scheduleStore.js     # data/schedules.json CRUD (atomic writes)
    scheduler.js         # node-cron registration + firing + result recording
    notify.js            # webhook notifications (hung off the runner globally)
    lint.js              # ansible-lint wrapper
    vault.js             # ansible-vault view/encrypt wrapper + $ANSIBLE_VAULT detection
    redact.js            # mask configured secrets before logging
    asyncHandler.js      # wrap async route handlers → forward rejections to the error middleware
  routes/                # one router per area; all under the /api auth guard
    auth.js me.js users.js config.js folders.js playbooks.js runs.js
    inventory.js schedules.js lint.js vault.js
  public/                # index.html, app.js, styles.css, vendor/codemirror (no build step)
  data/                  # gitignored runtime state (created on demand)
    playbooks/  runs/<id>.log + index.json  schedules.json  inventory.ini  users.json
  config.json            # gitignored runtime config (see below); config.example.json is the template
  systemd/ansible-panel.service   Dockerfile   .dockerignore
```

---

## Composition root: `createApp`

`createApp({ configPath, usersPath, spawn, runsDir, schedulesPath, cron, fetchFn })` builds the whole
object graph and returns an Express `app`. Every dependency after `configPath` is optional and defaults
to the real implementation; tests pass fakes.

```
createApp(deps)
 ├─ getConfig = () => loadConfig(configPath)         # re-read each call; cheap, always fresh
 ├─ userStore  = createUserStore(usersPath)           # per-user accounts; seeds admin from legacy hash
 ├─ runStore   = createRunStore(runsDir)
 ├─ runner     = createRunner({ spawn, store: runStore })
 ├─ tickets    = createTicketStore()
 ├─ scheduleStore = createScheduleStore(schedulesPath)
 ├─ scheduler  = createScheduler({ store: scheduleStore, runPlaybook: runScheduledPlaybook, cron })
 ├─ attachNotifier({ runner, getConfig, store: runStore, fetchFn })   # fires on every run completion
 └─ app.locals = { getConfig, userStore, runner, runStore, tickets, scheduler, scheduleStore }
```

`createApp` deliberately does **not** start cron jobs — only the entry point calls
`scheduler.reload()`, so importing the app in a test never spins real timers. The WebSocket server is
attached to the `http.Server` by the entry point (`attachWebSocket`), not inside `createApp`.

### Middleware / route order (this ordering is load-bearing)

```
express.json()
cookie-session            # lazily built on first request from config.sessionSecret; httpOnly, SameSite=Strict
                          # session carries { userId, username, role }
GET  /healthz             # public
POST /login, /logout      # public (authRoutes)
app.use('/api', requireAuth)   # everything below requires a valid session
  meRoutes                # GET /api/me, PUT /api/me/password — own-account ops
  userRoutes              # admin-only: CRUD /api/users
  configRoutes  folderRoutes  playbookRoutes  runRoutes
  inventoryRoutes  scheduleRoutes  lintRoutes  vaultRoutes
express.static('public')  # after the API so it can't shadow /api or /healthz
(err,req,res,next) => 500 # terminal 4-arg error handler — LAST; catches asyncHandler rejections
```

---

## Execution model (the core)

Running a playbook or adhoc command flows through one path:

```
POST /api/run/playbook            playbookRunSpec(cfg,{folderId,name,check})
POST /api/run/adhoc      ──argv──▶ / adhocCommand(...)              ──▶ runner.start({type,target,cmd,args})
(scheduler fire)                  runScheduledPlaybook(...)
```

`runner.start`:
1. Rejects if the **exact target** is already running (in-memory concurrency guard keyed by target;
   distinct targets run concurrently).
2. Creates a run record (`runStore.create`) → `{ id, type, target, status:'running', ... }`.
3. `spawn(cmd, args)` (the injected spawn), wires `stdout`/`stderr` through `lineSplitter`, and for each
   line: appends to `data/runs/<id>.log` **and** emits a `'line'` event `{runId,stream,line}`.
4. On `close`: flushes partial lines, releases the target, `runStore.finish` (status = `success` /
   `failed` / `cancelled`), and emits a `'status'` event `{runId,status,exitCode}`.

Two consumers subscribe to the runner's events:

- **`wsHub`** forwards `line`/`status` as JSON to connected WebSocket clients → live browser output.
- **`attachNotifier`** looks the run up and POSTs a webhook per `config.notify.on` → so *manual, adhoc,
  and scheduled* runs all notify, and the scheduler stays decoupled from notifications.

### Live output over an authenticated WebSocket

Browsers can't set custom headers on `WebSocket`, so streaming is authenticated with a **single-use
ticket**: the client calls `GET /api/ws-ticket` (session-authed) to get a short-TTL token, then opens
`ws://…/ws?ticket=…`. `wsHub` validates and consumes the ticket on the HTTP `upgrade`; without a valid
ticket the socket is destroyed — no run output reaches an unauthenticated client.

### Run/stream lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as routes/runs
  participant R as runner
  participant P as ansible (spawned)
  participant S as runStore
  participant W as wsHub
  participant N as notifier
  participant H as webhook

  Note over B,W: Authenticate the stream (browsers can't set WS headers)
  B->>API: GET /api/ws-ticket (session cookie)
  API-->>B: { ticket } — single-use, short TTL
  B->>W: WS upgrade /ws?ticket=…
  W->>W: consume(ticket) → ok, else destroy socket
  W-->>B: connection open

  Note over B,P: Start the run
  B->>API: POST /api/run/playbook { folderId, name }
  API->>R: start({ type, target, cmd, args })
  R-->>API: reject if target already running (→ 409)
  R->>S: create() → { id, status: running }
  R->>P: spawn(cmd, args) — argv arrays
  API-->>B: 202 { runId }

  Note over P,B: Stream output, line by line
  loop each stdout/stderr line
    P-->>R: chunk → lineSplitter → line
    R->>S: appendLog(id, line) — serialized (ordered)
    R->>W: emit 'line' { runId, stream, line }
    W-->>B: {type:'line'} — client filters by runId, appends to console
  end

  Note over P,H: Completion
  P-->>R: close(code, signal)
  R->>S: finish(id, { status, exitCode })
  R->>W: emit 'status' { runId, status, exitCode }
  W-->>B: {type:'status'} — update badge (success / failed / cancelled)
  R->>N: emit 'status'
  N->>H: POST summary (if config.notify.on matches)

  Note over B,S: Anytime later
  B->>API: GET /api/history · GET /api/history/{id}/log
  API-->>B: run records · full captured log
```

*Adhoc runs follow the same path (`POST /api/run/adhoc`); scheduled runs enter at `start(...)` with
`type:'scheduled'`, driven by the cron tick instead of the browser. The notifier is subscribed to the
runner globally, so every completed run — manual, adhoc, or scheduled — is a candidate for a webhook.*

### Scheduler

`data/schedules.json` holds `[{id,folderId,playbook,cron,enabled,lastRun,lastResult}]`. `scheduler.reload()`
(re)registers a `node-cron` job per enabled, cron-valid schedule. A firing starts a `type:'scheduled'`
run through the same runner, awaits its `status`, and records `lastRun`/`lastResult` (`skipped` when the
target is already running). `fire()` is fully guarded so a store I/O fault can never crash the always-on
daemon. Scheduling only fires while the process runs — pair with the systemd unit for always-on.

---

## Data & storage

`config.json` (gitignored; template in `config.example.json`):

```json
{ "host": "0.0.0.0", "port": 8080, "controllerIp": "",
  "sessionSecret": "<random>",
  "playbookFolders": [{ "id": "default", "label": "Managed", "path": "data/playbooks" }],
  "inventoryPath": "data/inventory.ini", "vaultPasswordFile": null,
  "notify": { "webhookUrl": null, "on": "failure" } }
```

User accounts (including bcrypt password hashes, usernames, and roles) live in `data/users.json`, not
in `config.json`. The legacy `passwordHash` key in `config.json` is consumed once by `seedAdminFromLegacy`
and can be removed afterward.

`data/` (gitignored, created on demand): `playbooks/` (the default registered folder), `runs/<id>.log`
plus `runs/index.json` (history), `schedules.json`, `inventory.ini`, and `users.json`.

**Durability:** `index.json` and `schedules.json` are written atomically (temp file → `rename`) so a crash
mid-write can't corrupt them. Run-log appends are serialized so streamed lines persist in emission order.
Concurrent history writes are serialized behind a promise-chain mutex.

**Inventory** is edited losslessly: `lib/inventory.js` parses the INI into an ordered `sections` model
where host lines are structured but comments and `[group:vars]`/`[group:children]` blocks ride along
verbatim; the client edits the fetched model in place and PUTs the whole thing back, so hand-maintained
inventories keep their comments.

---

## Security model

- **Authentication** — per-user accounts stored in `data/users.json`; users log in with a username +
  password (bcrypt). `POST /login` sets a signed, `httpOnly`, `SameSite=Strict` session cookie (SameSite
  mitigates CSRF on the cookie-authed mutating routes); the session carries `{userId, username, role}`.
  Everything except `/healthz`, `/login`, `/logout`, and static assets is behind `requireAuth`. The
  WebSocket uses the single-use ticket above. On first start after upgrading from the single-password
  version, `seedAdminFromLegacy` migrates the existing bcrypt hash in `config.json` into an `admin`
  account — no manual action required.
- **Authorization** — `requireRole(min)` enforces the role hierarchy admin > operator > viewer on each
  write/execute handler; viewer-only sessions are blocked from running or editing anything. See the full
  permission matrix in
  [`docs/superpowers/specs/2026-07-06-multi-user-accounts-design.md`](../docs/superpowers/specs/2026-07-06-multi-user-accounts-design.md).
- **Path confinement** — playbook file access goes only through `resolvePlaybookPath` →
  `getFolder` (must be a *registered* folder) + `sanitizeName` (rejects `/`, `\`, `..`, non-`.ya?ml`) +
  `resolveInFolder` (resolved path must stay inside the folder, guarding `..`/symlink escapes). The
  history-log route validates the run id against a UUID regex before touching the filesystem.
- **Command safety** — every external command is `spawn(cmd, argvArray)`; **never** a shell string,
  never `shell: true`. User input (host patterns, module args, playbook paths, vault file) is always a
  discrete argv element, so it can't inject a command.
- **Secret handling** — `GET /api/config` strips `sessionSecret`; `PUT /api/config` writes only a
  whitelist (`controllerIp`, `notify`, `vaultPasswordFile`, `inventoryPath`) so a client can't touch the
  session secret. User passwords are bcrypt-hashed in `data/users.json` and never returned by any API
  endpoint. Vault: the password *file path* is passed to `ansible-vault` as an argv element and never
  read, returned, or logged; only decrypted content goes to the authed client; **encrypt is atomic**
  (plaintext → temp → `ansible-vault encrypt` → `rename`, guard first) so it can never leave plaintext
  at rest on failure. `lib/redact.js` masks configured secrets before logging.
- **Secrets never committed** — `config.json`, `data/`, and vault files are gitignored; `.dockerignore`
  keeps them out of the image.

---

## Testability seams

`createApp` accepts `{ spawn, cron, fetchFn, runsDir, schedulesPath, configPath }`. Tests inject:

- a **fake spawn** (an `EventEmitter` child with `stdout`/`stderr`/`stdin` + a `close` event) — exercises
  the runner, lint, and vault end-to-end without invoking real Ansible;
- a **fake cron** (captures the scheduled callback, returns a `.stop()`able task) — no real timers;
- a **fake fetch** — asserts webhook payloads without network;
- **temp dirs** for `runsDir`/`schedulesPath` and a temp `configPath`.

The result: ~120 fast, deterministic tests covering auth gating, role enforcement, user management
(CRUD, last-admin guard, migration), path-traversal rejection, concurrency, cancel, WebSocket ticket
auth (a real listening server + `ws` client), inventory round-trip, scheduler firing/resilience,
notifier isolation, and the lint/vault flows.

---

## Deployment

- **Bare:** `npm install && npm run init` (creates the first admin account) `&& npm start` → `0.0.0.0:8080`.
  Requires `ansible`/`ansible-playbook` (and `ansible-lint`/`ansible-vault` for those features) on `PATH`.
- **systemd:** `systemd/ansible-panel.service` runs it as an always-on service (needed for scheduling).
- **Docker:** the `Dockerfile` bundles Node + `ansible` + `ansible-lint` in one image; mount
  `config.json` and `data/` as volumes. Keep it on the LAN.

---

## Build history & extension points

Built in six reviewed phases (spec + plans in [`../docs/superpowers/`](../docs/superpowers/)):
**1** manager · **2** execution engine · **3** inventory editor · **4** scheduler + notifications ·
**5** lint + vault + Docker + hardening · **6** multi-user accounts + roles.

The seams make extensions natural: a new run type reuses `runner.start`; a new external tool reuses
`captureCommand` + `resolvePlaybookPath`; a new persisted collection follows the `runStore`/`scheduleStore`
pattern (atomic writes); a new API area is a `routes/*.js` mounted under the `/api` guard. Known optional
follow-ups (minor UI polish, email notifications) are tracked in the gitignored SDD ledger.
