# Incus Control — Resource Forms, Phase 3: Profile Forms

**Date:** 2026-08-03
**Status:** Approved (design)
**App:** `incus-control/`
**Epic (final phase):** Replace raw-config editing of storage/networks/profiles with forms.
Phase 1 (storage :v50–52) ✅, Phase 2 (networks :v53) ✅. **This is Phase 3 — Profiles.**

## Problem

Profiles are still edited via the raw-JSON editor. A profile has two parts — **config**
(open-ended key/values like `limits.cpu`, `limits.memory`, `boot.*`, `security.*`) and
**devices** (named devices, each a type + type-specific keys). Replace the raw editor with a
structured form.

## Scope

- **Config:** curated fields (`limits.cpu`, `limits.memory`, description) **+ an advanced
  key/value table** — reusing the existing `lib/instanceConfig.js` (CURATED_KEYS,
  PROTECTED_PREFIXES, validateConfigEdit, mergeConfig). Profile config is an open keyspace, so
  a "form per key" isn't possible; this hybrid matches the instance config editor.
- **Devices:** a devices editor (add/edit/remove named devices) with **full forms for
  nic, disk, gpu, proxy**, plus a **raw device** escape hatch (arbitrary type + key/values)
  for unix-char/usb/pci/tpm/infiniband/etc.
- Profiles are **cluster-wide** (a single object) → **no per-member step** (simpler than
  storage/networks).

## Architecture (mirrors Phases 1–2)

- Reuse admin CRUD; replace the generic POST/PUT for **profiles** with a dedicated
  form-aware create/update (GET/DELETE stay generic). Exclude profiles from the generic loop.
- Pure, tested `lib/profileForm.js`: device-type **schemas**, `buildDevice`,
  `buildProfileBody`, `validateProfile` (device validation; config via `validateConfigEdit`).
- Schema served via `GET /api/profile-schema` (config curated fields + device-type field
  metadata); `public/app.js` renders forms from it and posts structured values; the route
  assembles the final `{ description, config, devices }` server-side.
- Incus is the final validator; errors surface via the existing middleware.

## Device-type form fields (flat string keys per Incus device model)

- **nic** — `network` (managed network name) OR `nictype`+`parent`; `name` (guest iface),
  `ipv4.address`, `hwaddr`.
- **disk** — `pool`, `path` (`/` for root), `source`, `size`.
- **gpu** — `gputype` (physical/mdev/mig), `pci`, `id`, `vendorid`, `productid`.
- **proxy** — `listen` (e.g. `tcp:0.0.0.0:8080`), `connect` (e.g. `tcp:127.0.0.1:80`),
  `bind`, `nat`.
- **raw** — freeform `type` + key/value rows (for any other device type).

Each device has a **name** (map key) + `type`. Devices are stored as
`devices: { <name>: { type, ...stringKeys } }`.

## Create vs Edit

- **Create:** `name` + description + config + devices.
- **Edit:** `name` locked; description/config/devices editable. Config edit uses
  `mergeConfig`/`validateConfigEdit` (never clobbers `volatile.*`/`image.*`). Devices are
  replaced with the edited set (a profile's device map is authoritative).
- No immutability constraints beyond `name` (profiles are freely editable) and no per-member
  handling.

## API changes

- `routes/resourceMgmt.js`: exclude `profiles` from the generic POST/PUT; add dedicated
  profile create (`{ name, description, config, devices }`) + update
  (`{ description, config, devices }`, fetch existing → merge config, set devices) +
  `GET /api/profile-schema`. Admin-gated. `incusClient` profile methods already exist
  (no target needed — cluster-wide).

## Pure/testable core — `lib/profileForm.js`

- `DEVICE_TYPES = ['nic','disk','gpu','proxy']`; `deviceTypeSchema(type)` → fields.
- `buildDevice(type, values)` → `{ type, ...nonBlankStringKeys }` (raw type passes through).
- `buildProfileBody({ description, config, devices, existing, edit })` → assembles
  `{ description, config, devices }`; config via mergeConfig on edit.
- `validateProfile({ name, devices })` → `{ ok, errors }`: name format (create); each device
  has a name + valid type; type-specific required keys (disk needs `pool` or `source`; proxy
  needs `listen`+`connect`; nic needs `network` or `nictype`).

## UI

Resources dialog → **Profiles** tab:
- **New/Edit** → `#profile-editor-dialog`: name (locked on edit) + description; a **config**
  section (curated cpu/mem + advanced key/value rows); a **devices** section (list of device
  cards; "Add device" → pick name+type → type form; edit/remove; raw-device option).
- Raw-JSON escape hatch retained for the whole profile.

## Testing

- Unit-test `lib/profileForm.js`: `deviceTypeSchema` per type; `buildDevice` (blank omit,
  coercion, raw passthrough); `buildProfileBody` (assembles config+devices; edit merges
  config, preserves protected keys); `validateProfile` (device required keys, name).
- Route tests (supertest, fake client): create/update assemble the right body; config merge
  on edit; admin gating; `GET /api/profile-schema`.
- Front-end string-assertion (profile dialog, config curated+advanced, devices editor,
  device-type forms, add/remove device, routed from Profiles tab).

## Deployment

Standard GitOps: build/push `:v54`, bump manifest, push, hard-refresh ArgoCD, confirm pod.

## Non-goals

- Modeling every device type as a form (nic/disk/gpu/proxy only; rest via raw device).
- Cluster per-member handling (profiles are cluster-wide).
- Reworking instance config (reused as-is).
