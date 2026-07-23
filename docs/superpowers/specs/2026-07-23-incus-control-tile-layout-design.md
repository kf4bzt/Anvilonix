# Incus Control — Tile Layout (Containers / VMs / OCI sections) Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (UI addon; current image `:v13`)

## Context

The instances view is a single flat table. This addon replaces it with **neon-outlined tiles** grouped into **three divider-separated sections** — Containers, Virtual Machines, Docker OCI — matching the house neon aesthetic of the sibling apps. Each tile surfaces more per-instance detail (Name, Type, Status, IPv4, Host, Created, Image) plus the existing actions.

**Validated field sources (live server):** `type` (`container`/`virtual-machine`); **OCI** distinguished by `config['image.type'] === 'oci'` (LXC containers are `squashfs`/`root.tar.xz`); **Image** from `config['image.description']` (e.g. `"Debian bookworm amd64 (…)"`, `"docker.io/library/nginx (OCI)"`); **Created** from `created_at`; **Host** from `location` — which returns `"none"` on a standalone (non-clustered) server, so it falls back to the registered server name. The list already fetches `recursion=2`, which carries both `config` and `state`.

## Goals

- Three always-present sections with neon dividers: **Containers**, **Virtual Machines**, **Docker OCI** (empty sections show "No instances.").
- Each instance is a **neon-outlined tile** showing Name, Type, Status, IPv4, Host, Created, Image, plus an operator-only action row (Start/Stop, Restart, Snapshots, Console, Delete).
- Per-section neon accent to match the other homelab apps.

## Non-Goals

- No change to actions, roles, or any backend behavior beyond the enriched list projection.
- No sorting/filtering controls, no drag/reorder, no persisted layout prefs.
- No hover-only/menu actions (buttons are always shown, operator-gated).

## Architecture

### Backend

**`lib/instanceView.js`** — **pure, unit-tested**:
```
projectInstance(inst, serverName) → {
  name, type, status,
  ipv4,                                  // reuse instanceIPv4(inst)
  host,                                  // inst.location if set & !== 'none' else serverName
  createdAt,                             // inst.created_at
  image,                                 // inst.config['image.description'] || ''
  category,                              // 'vm' if type==='virtual-machine'; else 'oci' if config['image.type']==='oci'; else 'container'
}
```
Imports `instanceIPv4` from `./instanceIPv4.js`.

**`routes/instances.js`** — the list route (`GET …/instances`) now resolves the **server entry** (for the name + 404), builds the client, and returns `list.map((i) => projectInstance(i, server.name))`. (Other instance routes unchanged.)

### Frontend (`public/`)

- **`index.html`**: replace the `<table id="instances">…</table>` + `#empty` `<p>` with a `#sections` wrapper containing three `<section>`s (each: a `.section-head` divider heading + a `.tiles` grid with ids `#tiles-container` / `#tiles-vm` / `#tiles-oci`), plus a kept `#empty` `<p>` for the no-server / error message. `#sections` and `#empty` toggle: sections shown when a server is selected, `#empty` shown otherwise.
- **`styles.css`**: neon section heads (accent color + underline divider + glow), a responsive `.tiles` grid (`repeat(auto-fill, minmax(280px,1fr))`), neon-outlined `.tile` cards (accent border + glow), `.tile-name` (accent, bold, glow), `.tile-field` (muted key + value), `.tile-actions` row, `.section-empty` muted text. Per-category accent via `.inst-section[data-cat=…] { --accent: … }` (container=cyan `--neon`, vm=purple `--neon2`, oci=green).
- **`app.js`**:
  - `loadInstances()` groups the projected instances by `category` into the three grids; each empty grid gets a muted "No instances."; toggles `#sections`/`#empty`.
  - New `tile(inst)` builds a tile (all fields via `textContent`; status value carries `status-<Status>` class; action row is `op-only`, reusing `act`/`del`/`openSnapshots`/`openConsole`). Console button only for running.
  - Remove the now-unused `row()`.
  - Reuse the existing `fmtDate` for Created.

## Security & Testing

- No role/authz change (actions stay operator-gated + `op-only`); the list route is unchanged in auth (any authed). All tile text via `textContent` (no XSS).
- **Tests** (`node --test`):
  - `instanceView.js`: `projectInstance` — category classification (vm / oci via `image.type` / plain container), host fallback (`location:'none'`→serverName, real location kept), image from `image.description`, ipv4 wired, createdAt mapped.
  - `routes/instances.js` list test updated: fake instances carry `config` + `state`; asserts the enriched projected shape and that `host` falls back to the server name.
  - Static test: assert the three-section markup (e.g. `id="tiles-oci"` + "Virtual Machines"); the old `<th>IPv4</th>` assertion is removed (the table is gone).

## Deployment

- No new k8s resources. Rebuild, bump `:v13 → :v14`, ArgoCD sync (Recreate).

## Open questions / follow-ups

- Later: sort/filter within sections; a compact/table toggle; per-tile live status refresh via the `/1.0/events` stream (Phase 4 territory).
