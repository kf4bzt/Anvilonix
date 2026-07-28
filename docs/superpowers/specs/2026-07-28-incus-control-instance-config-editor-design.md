# Incus Control — Instance Configuration Editor (design)

Date: 2026-07-28
Status: Approved (brainstorming) — closes the last gap in Roadmap **Milestone 2 — Instance Workspace (v0.3)**.

## Problem

Milestone 2 ("Instance Workspace") is almost entirely implemented in the current
codebase (console, logs with follow/search/download, snapshots, network/storage
device views, per-instance CPU/memory metrics, and an instance workspace/drawer).
The one genuine gap is a **configuration editor with validation**: today the
`#config-dialog` lets an operator change **profiles** and **NICs**, but there is no
way to edit an instance's resource limits (`limits.cpu`, `limits.memory`),
description, or other config keys from the UI. This feature closes that gap.

## Goals

- Let an operator edit an instance's resource limits, description, and arbitrary
  config keys, with validation, from the existing Config dialog.
- Preserve the app's "operational confidence" posture: safe curated fields for the
  common 95%, a clearly-separated advanced escape hatch, and honest guidance when a
  change needs a restart.
- Follow the project's established patterns: a pure, unit-tested lib; an
  operator-gated route on an injected client; XSS-safe DOM-built UI; TDD.

## Non-goals

- No general resource CRUD changes (profiles/networks/pools already have an editor).
- No device editing here (NICs/ports already have dedicated flows).
- No bulk/multi-instance config editing (that's Milestone 3).
- No automatic restart — the user restarts via existing controls when they choose.

## Decisions (from brainstorming)

1. **Editable scope:** curated fields (`limits.cpu`, `limits.memory`, `description`)
   **plus** an advanced key/value table for arbitrary config keys.
2. **Restart UX:** *Save + inform.* Apply immediately; if the change needs a restart
   to take effect, show a non-blocking notice. No auto-restart.
3. **Advanced-key validation:** *well-formed + pass-through.* Client and server check
   key/value shape only; Incus is the source of truth and its rejection message is
   surfaced inline via the existing error middleware.

## Architecture

### Backend

**New pure lib `lib/instanceConfig.js`** (no I/O; fully unit-testable):

- `CURATED_KEYS = ['limits.cpu', 'limits.memory']`
- `PROTECTED_PREFIXES = ['volatile.', 'image.']` — never added, edited, or removed
  by the editor; always preserved.
- `validateConfigEdit({ description, cpu, memory, config })` → returns a normalized
  intent `{ description, cpu, memory, config }` or throws an `Error` with
  `statusCode: 400, expose: true` and a clear message. Rules:
  - `cpu`: a positive integer string (core/vCPU count) or `''`/absent (unset
    `limits.cpu`). Richer forms (pinning, `limits.cpu.allowance`) go through the
    advanced table.
  - `memory`: a size string matching `^\d+(\.\d+)?(%|[KMGTP]i?B|B)$` (e.g. `2GiB`,
    `512MiB`, `50%`) or `''`/absent (unset `limits.memory`).
  - `description`: string, length ≤ 255. **Absent vs. empty:** if the request omits
    `description`, the intent omits it and the current description is preserved; if
    `description` is present (including `''`), it is set (so the user can clear it).
  - `config` (advanced): each key matches `^[a-z0-9]([a-z0-9._-]*)$`; values are
    strings (coerced); no duplicate keys; a key may **not** be a curated key or a
    protected prefix (those are rejected with a specific message).
- `mergeConfig(currentConfig, intent)` → the new full config object:
  1. Start from a shallow copy of `currentConfig` (retains everything, incl.
     `volatile.*`/`image.*`).
  2. Curated: set `limits.cpu`/`limits.memory` when provided; delete the key when
     the field is blank (unset).
  3. Advanced reconciliation — the advanced table is the desired end-state of the
     *editable* keys. Compute `editableCurrentKeys` = keys in `currentConfig` that
     are **not** curated and **not** protected. For each such key absent from
     `intent.config` → delete (user removed it). For each key in `intent.config` →
     set (add/edit).
  4. Protected keys are never touched.
- `changedKeys(oldConfig, newConfig)` → array of keys whose value was added,
  removed, or changed.
- `restartRequired({ type, running, changed })` → `true` **only** when
  `running === true` **and** `type === 'virtual-machine'` **and** `changed`
  intersects `CURATED_KEYS`. Containers apply CPU/memory live, so they never raise
  the notice.

**New route (in `routes/instances.js`)** —
`PUT /api/servers/:serverId/instances/:name/config`, `operator`-gated:

1. `validateConfigEdit(req.body)` (throws → 400 via `asyncHandler` + error mw).
2. `clientFor(req,res)` (404 unknown server).
3. `inst = await c.getInstance(name)`.
4. `newConfig = mergeConfig(inst.config || {}, intent)`.
5. `changed = changedKeys(inst.config || {}, newConfig)`.
6. Full-config PUT (mirrors the existing NIC/port removal path):
   `await c.putInstance(name, { architecture: inst.architecture, config: newConfig,
   devices: inst.devices, ephemeral: inst.ephemeral, profiles: inst.profiles,
   description: 'description' in intent ? intent.description : inst.description })`.
7. Respond `{ ok: true, restartRequired: restartRequired({ type: inst.type,
   running: inst.status === 'Running', changed }) }`.

No `lib/incusClient.js` change — `getInstance` and `putInstance` already exist.

### Frontend (`public/index.html` + `public/app.js`)

- **Markup** in `#config-dialog`, above Profiles: a "Resource limits" block
  (`#cfg-cpu`, `#cfg-memory`, `#cfg-desc`), a collapsible "Advanced config keys"
  table (`#cfg-config` with add-row form `#cfg-config-add` → key/value inputs),
  a `#cfg-save-config` button, `#cfg-config-error`, and a `#cfg-restart-note` area.
  Independent of the existing "Save profiles" and NIC controls.
- **`openConfig(name)`** additionally fetches the instance
  (`GET …/instances/:name`) and populates the curated fields (from
  `config['limits.cpu']`, `config['limits.memory']`, `description`) and the advanced
  table (config keys excluding `volatile.*`, `image.*`, and the two curated keys).
- **`saveConfig()`** gathers curated fields + advanced rows into
  `{ description, cpu, memory, config }`, `PUT`s to the config route; on success:
  success toast; if `restartRequired`, render the non-blocking notice
  "Saved. Restart `<name>` for limit changes to take full effect."; then refresh
  instances. On error, show the message inline (`#cfg-config-error`).
- All rows/values built with DOM APIs / `textContent` (XSS-safe), matching the
  existing dialog code.

## Data flow

```
operator edits fields → saveConfig()
  → PUT /api/servers/:id/instances/:name/config { description, cpu, memory, config }
    → validateConfigEdit (400 on bad shape)
    → getInstance → mergeConfig(current, intent) → putInstance(full config)
    → { ok, restartRequired }
  → toast (+ restart notice if VM running & limit changed) → reload instances
```

## Error handling

- Invalid input (curated or advanced shape) → 400 with a specific message, shown
  inline; nothing sent to Incus.
- Unknown server → 404.
- Incus rejects an advanced key/value → surfaced verbatim (Incus errors carry
  `expose: true`) through the existing error middleware, shown inline.
- Insufficient role → 403 (operator guard).

## Testing (TDD)

- **`test/instanceConfig.test.js`** (pure lib): valid/invalid cpu, memory format,
  description length; advanced key charset, dup keys, curated/protected collision;
  `mergeConfig` add/edit/remove and `volatile.*`/`image.*` preservation and curated
  set/unset; `changedKeys`; `restartRequired` truth table (VM-running+limit → true;
  container → false; stopped → false; non-limit change → false).
- **`test/instance-config-api.test.js`** (route, injected fake client): valid PUT
  calls `putInstance` with merged config and returns `restartRequired`; 400 on
  invalid input; 404 unknown server; viewer → 403.

## Docs & delivery

- **`ROADMAP.md`:** move all seven Milestone 2 items into "Completed" and mark
  v0.3 delivered (this editor is the last gap).
- **`CHANGELOG.md`:** add an entry for the instance configuration editor.
- **Delivery:** runtime change → to go live, build/push a new image (`:v31`) and bump
  `k8s/incus-control/deployment.yaml`, same GitOps path as `:v30`. Called out at the
  end; a separate, user-gated step.

## Files

- New: `lib/instanceConfig.js`, `test/instanceConfig.test.js`,
  `test/instance-config-api.test.js`.
- Modified: `routes/instances.js`, `public/index.html`, `public/app.js`,
  `ROADMAP.md`, `CHANGELOG.md`.
