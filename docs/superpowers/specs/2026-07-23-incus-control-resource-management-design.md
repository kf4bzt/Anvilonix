# Incus Control — Resource Management (Profiles / Networks / Storage Pools CRUD) Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (feature; current image `:v16`)
**Base:** Phase 4 resources (read-only listing already shipped)

## Context

Phase 4 added read-only listing of networks, storage pools, and profiles in the Resources modal. This adds **create / edit / delete** for all three, via a JSON editor, admin-gated.

**Validated CRUD against the live server (Incus 7.0.1):**
- Profiles: `POST /1.0/profiles`, `PUT /1.0/profiles/<n>`, `DELETE /1.0/profiles/<n>` — full CRUD works (config + devices editable).
- Networks: `POST/PUT/DELETE /1.0/networks/<n>` — work for **managed** networks (Incus-created); existing unmanaged host bridges (e.g. `br0`, `managed:false`) can't be edited/deleted.
- Storage pools: `POST/DELETE /1.0/storage-pools[/<n>]` work; `PUT` is constrained — driver/source/size are immutable, so a full-config replace that changes them errors (edits are effectively description + mutable keys).
- Object shapes: profiles have `config` + `devices` maps; networks have `type` + `config`; pools have `driver` + `config`.

## Goals

- Admin create / edit / delete of **profiles**, **networks**, **storage pools** via a JSON editor.
- Editing pre-fills the object's writable subset; save PUTs it back.
- Listing stays open to any authenticated user (unchanged).

## Non-Goals

- No structured/field-by-field forms (JSON editor covers arbitrary config/devices).
- No editing of unmanaged networks (Incus disallows). No storage-pool immutable-key changes (Incus disallows).
- No YAML (native JSON, no build step / no frontend lib).

## Architecture

### Backend

**`lib/incusClient.js`** — add (each over the existing `call()` envelope, names URL-encoded):
- `createProfile(body)`, `getProfile(name)`, `updateProfile(name, body)` [PUT], `deleteProfile(name)`
- `createNetwork(body)`, `getNetwork(name)`, `updateNetwork(name, body)`, `deleteNetwork(name)`
- `createStoragePool(body)`, `getStoragePool(name)`, `updateStoragePool(name, body)`, `deleteStoragePool(name)`

**`routes/resourceMgmt.js`** — a generic type→ops map for `profiles` / `networks` / `storage-pools`, resolving the client via the shared `clientFor` 404 sentinel:
- `GET /api/servers/:serverId/{type}/:name` (any authed) → full object.
- `POST /api/servers/:serverId/{type}` (**admin**) → `name` (string, non-empty) required (400 otherwise); create from body.
- `PUT /api/servers/:serverId/{type}/:name` (**admin**) → update from body.
- `DELETE /api/servers/:serverId/{type}/:name` (**admin**).
- Wired into `createApp` after `healthRoutes`, reusing the injected `clientFactory`.

(No new path collisions: `profiles`/`networks`/`storage-pools` segments are distinct from `instances`/`snapshots`/`health`/`resources`.)

### Frontend (`public/`)

- **Resources modal** (existing tabs Networks / Storage / Profiles) gains:
  - A **New …** button (`admin-only`) in the header; label tracks the active tab; opens the editor with a minimal template.
  - An **Actions** column (`admin-only`) per row: **Edit** + **Delete**. For networks, only when `managed`.
- **`#resource-editor-dialog`**: a `<textarea>` JSON editor + `#reditor-error` + Cancel/Save.
  - **New** template per type: profile `{name,description,config,devices}`; network `{name,type:'bridge',description,config:{ipv4.address:'auto',ipv4.nat:'true'}}`; pool `{name,driver:'dir',description,config:{}}`.
  - **Edit**: `GET …/{type}/:name` → pre-fill the writable subset (`{description,config[,devices]}`; `devices` only for profiles; `type`/`driver` omitted since immutable).
  - **Save**: `JSON.parse` the textarea (parse error → inline message); New → `POST …/{type}`; Edit → `PUT …/{type}/:name`; on success close + reload the resources list (keeping the current tab). Incus errors surface inline.
  - **Delete**: confirm → `DELETE`, then reload.
- Type mapping: tab `storage` → `storage-pools`, else the tab name.

## Security & Testing

- Create/edit/delete are `requireRole('admin')` server-side; `GET …/{type}/:name` and the `/resources` listing are any authed. Frontend `admin-only` is cosmetic.
- All editor input is JSON parsed client-side; the object is sent as a JSON body. All list/table rendering via `textContent`.
- **Tests** (`node --test`):
  - `incusClient`: the 12 methods hit the right method/path/body (fake transport) — at least one create (POST body), one get, one update (PUT path+body), one delete per family, spot-checked.
  - `routes/resourceMgmt.js`: admin can create (201, name required→400) / get / update / delete for a type; viewer AND operator get 403 on create/update/delete (admin-only); `GET …/{type}/:name` works for any authed; unknown server → 404; the generic loop wires all three types (create hits the right client method per type).
  - Static test asserts `resource-editor-dialog` markup.

## Deployment

- No new k8s resources. Rebuild, bump `:v16 → :v17`, ArgoCD sync (Recreate).

## Open questions / follow-ups

- Later: structured helpers for common network/pool config; a "duplicate" action; validation hints; per-key immutability warnings for pools; profile device add/remove helpers.
