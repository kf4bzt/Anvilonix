# Incus Control — Multi-Server (Fleet) Overview (design)

Date: 2026-07-28
Status: Approved (brainstorming). Third sub-project of Roadmap **Milestone 3 — Infrastructure Management (v0.4)**.

## Problem

The app operates on one selected server at a time (`currentServer` + a switcher), with
per-server `/health`, `/resources`, and `/confidence` endpoints. There is no way to see
the whole registry at a glance. This adds a fleet overview: every registered server's
health and confidence side by side, with aggregate totals.

## Goals

- One dedicated top-level view showing every registered server's summary.
- Per server: reachability, instance total/running, CPU threads, memory %, worst storage
  pool %, and infrastructure confidence (score + label).
- Aggregate totals (servers, instances, running).
- Per-server failure isolation — one unreachable server never blocks the others.

## Non-goals

- No cross-server mutations (this view is read-only; clicking a card just switches to
  that server's Dashboard).
- No new per-server metric that doesn't already exist (reuses the health/confidence engines).
- No auto-polling of the fleet (load on open + manual Refresh — keeps the fan-out light).

## Decisions (from brainstorming)

1. **Placement:** a dedicated top-level "Fleet Overview" view (sibling of Dashboard),
   global (no server needs selecting). Clicking a server card switches to it.
2. **Confidence:** included per server (the heavier per-workload evaluation), because
   each server is fetched independently so one slow server doesn't block the rest.
3. **Refresh:** load on open + a manual Refresh button (no 10s auto-poll).

## Architecture

### Backend

- **`lib/overview.js`** (new; injected-client testable):
  - `evaluateServerConfidence(client, serverName)` — the confidence orchestration
    **extracted verbatim** from `routes/confidence.js`: fetch instances/resources/pools,
    normalize the host + pools, project instances, evaluate each workload's confidence,
    and return `{ infrastructure, workloads, host, instances }` (the route uses the first
    two; the summary uses `host`/`instances`).
  - `summarizeServer(client, serverName)` → calls `evaluateServerConfidence` and returns
    the compact card summary:
    `{ reachable: true, instances: { total, running }, cpuThreads, memoryUsed,
      memoryTotal, worstPoolPct, confidence: { score, label } }`
    where `worstPoolPct = Math.round(max over pools of used/total*100)` or `null` when no
    pools report capacity.
- **`routes/confidence.js`** — refactor to call `evaluateServerConfidence(client, server.name)`
  and respond `{ infrastructure, workloads }`. **Response is byte-for-byte unchanged** —
  the existing confidence tests must still pass.
- **`routes/overview.js`** (new) — `GET /api/overview` (any-authed read):
  - `const servers = await getServerStore().list();`
  - `Promise.all` over servers, each wrapped in try/catch: `clientFactory(s)` +
    `summarizeServer(client, s.name)` → `{ id, name, ...summary }`; on any failure →
    `{ id, name, reachable: false }`.
  - `totals = { servers: n, instances: Σ reachable total, running: Σ reachable running }`.
  - respond `{ totals, servers: [...] }`.
- **`server.js`** — import and mount `overviewRoutes({ getServerStore, clientFactory })`
  after `confidenceRoutes` (under `/api`, so `requireAuth` covers it).

### Frontend (`public/app.js`, `public/index.html`, `public/styles.css`)

- **Nav + view:** a top-level **Fleet Overview** nav entry (`#nav-fleet`, near Dashboard)
  and a `<section id="fleet-view" class="hidden">` in `<main>`.
- **`showFleet()`** (mirrors the recovery/center view-switch): add `fleet-mode` to `<main>`
  (remove other mode classes), hide all `<main>` children, show `#fleet-view`, set the
  topbar title, `setActiveNav('nav-fleet')`; then `await loadFleet()`.
  - CSS `main.fleet-mode > :not(#fleet-view){display:none!important}` +
    `main.fleet-mode > #fleet-view{display:block!important}` (mirrors `.center-mode`).
  - `showDashboard`/`showWorkloadCenter`/`openCenter`/recovery must add `fleet-mode` to
    the classes they remove so leaving the fleet view is clean.
- **`loadFleet()`**: `GET /api/overview` → render aggregate totals + a card grid into
  `#fleet-view`. Each card: server name, a reachable/unreachable dot, instances
  `total / running`, CPU threads, memory % (`memoryUsed/memoryTotal`), worst pool %,
  and confidence `score% (label)`. Unreachable servers render a muted "unreachable" card.
  A **Refresh** button re-runs `loadFleet()`. Every value `escapeHtml`-wrapped.
- **Click a card** → `selectFleetServer(id)`: set `currentServer = id`, sync
  `#server-select`, `showDashboard()`, `refreshDashboard()`.

## Data flow

```
open Fleet Overview → showFleet → GET /api/overview
  server fans out: for each registered server (independent try/catch)
    clientFactory → summarizeServer → { reachable, instances, cpu, mem, worstPool, confidence }
  → { totals, servers[] } → render cards + totals
click a card → switch currentServer → Dashboard
```

## Error handling

- Per-server failure (unreachable, TLS, timeout) → `{ reachable: false }`; totals count
  only reachable servers; the view still renders every card.
- `/api/overview` requires auth (any role); it is read-only.
- Empty registry → `totals.servers: 0` and an empty grid with a "no servers" message.

## Testing (TDD)

- **`test/overview.test.js`** (fake client): `summarizeServer` returns correct instance
  counts, cpuThreads, memory, `worstPoolPct` (incl. the no-pools → `null` case), and
  confidence `{ score, label }`; `evaluateServerConfidence` returns `infrastructure` +
  `workloads`.
- **`test/overview-api.test.js`** (supertest): `GET /api/overview` with two servers where
  one client's calls throw → that server is `reachable: false` and totals sum only the
  reachable one; a viewer gets 200 (any-authed).
- **`test/confidence` (existing)** must still pass unchanged after the refactor.
- **Fleet UI test** (markup/wiring): `#nav-fleet`, `showFleet`, `#fleet-view`, and the
  `/api/overview` fetch present.

## Files

- **New:** `lib/overview.js`, `routes/overview.js`, `test/overview.test.js`,
  `test/overview-api.test.js`, a fleet UI test file.
- **Modified:** `routes/confidence.js` (use the shared helper), `server.js` (mount),
  `public/index.html` (nav + `#fleet-view`), `public/app.js` (`showFleet`/`loadFleet`/
  `selectFleetServer` + mode handling + nav wiring), `public/styles.css` (`fleet-mode` +
  cards), `CHANGELOG.md`, `ROADMAP.md`, `package.json` (→ `0.2.0-alpha.27`).

## Delivery

Runtime change → build/push `:v35` + bump `k8s/incus-control/deployment.yaml`, same
GitOps path as `:v34`. Separate, user-gated step.
