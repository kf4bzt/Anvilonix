# Incus Control — Storage/Network/Profile Forms, Phase 1: Storage Pool Forms

**Date:** 2026-07-31
**Status:** Approved (design)
**App:** `incus-control/`
**Epic:** Replace raw-config/YAML editing of storage, networks, and profiles with structured, driver/type-aware forms. Delivered in three phases; this spec is **Phase 1 — Storage Pools**. (Phase 2 = Networks, Phase 3 = Profiles.)

## Problem

The panel already has admin CRUD for storage pools, networks, and profiles
(`routes/resourceMgmt.js`), but the editor is a **raw JSON textarea**
(`#resource-editor-dialog` → `#reditor-json`). Changing any of these means
hand-editing the raw config blob — the same friction as `incus storage edit`.
Phase 1 replaces that, for **storage pools**, with **full driver-aware forms**.

## Scope (Phase 1)

Full forms for these drivers: **btrfs, zfs, lvm, ceph (rbd), dir**. (`dir` also
covers NFS-backed pools — you mount the NFS export on the host and point a `dir`
pool at it; Incus has no native `nfs` driver. Ceph rbd is the real shared-storage
route for smooth VM migration.)

## Architecture

- The CRUD **routes already exist** and are reused (`resourceMgmt.js`: GET/POST/
  PUT/DELETE `…/storage-pools[/:name]`, admin-gated). Phase 1 adds:
  - A **target-aware create** for clustered environments (per-member config).
  - Front-end **driver forms** replacing the raw-JSON editor for storage pools.
- A pure, unit-tested `lib/storagePoolForm.js` holds the per-driver **schema**,
  **config builder**, **validation**, and the **cluster create plan**. The UI
  renders from the schema; Incus remains the final validator (errors surfaced via
  the existing error middleware).

## Per-driver form fields

Common to every driver: `name`, `description`.

- **dir** — `source` (host path; e.g. an NFS mountpoint).
- **btrfs** — `source` (block device / existing subvol; blank ⇒ loop file),
  `size` (loop size when no source), `btrfs.mount_options`.
- **zfs** — `source` (existing zpool/dataset; blank ⇒ loop), `zfs.pool_name`,
  `size` (loop), `zfs.clone_copy`.
- **lvm** — `source` (VG or block device), `lvm.vg_name`, `lvm.thinpool_name`,
  `lvm.use_thinpool` (bool), `size`.
- **ceph (rbd)** — `ceph.cluster_name` (default `ceph`), `ceph.osd.pool_name`,
  `ceph.user.name` (default `admin`), `ceph.rbd.clone_copy` (bool),
  `ceph.osd.pg_num`.

Schema entries mark each field's type (text/number/bool/select), default, and
**mutability** (see below).

## Create vs Edit — immutability

Incus makes `driver`, `source`, and `size` **immutable after creation**. The
schema flags these. On **Create** the full form is shown with a driver picker; on
**Edit** the driver + immutable fields render **read-only**, and only mutable keys
(e.g. `description`, some driver options) are editable. This prevents rejected
edits and matches Incus behavior.

## Cluster-aware creation

The target environment may be a cluster (theirs has 3 members). Pool creation
differs by driver:

- **Local drivers (dir/btrfs/zfs/lvm):** `source`/`size` are **per-member**. Incus
  requires a two-step create: for each member `POST /1.0/storage-pools?target=<member>`
  with that member's `{name, driver, config:{source,size,…}}` (pending), then a
  final `POST /1.0/storage-pools` (no target) with the shared config to actually
  create it cluster-wide. The create form shows a **per-member row** (source/size)
  for local drivers.
- **Ceph (rbd):** cluster-wide, **single** config — no per-member step.
- **Standalone (non-cluster) environments:** single config, no per-member step.

`buildClusterCreate(driver, name, sharedConfig, perMember[])` returns the ordered
list of `{ target|null, body }` calls; the route executes them in order and rolls
back best-effort (delete the pending pool) if a step fails.

## API changes

- `incusClient.createStoragePool(body, target?)` gains an optional `target` →
  `POST /1.0/storage-pools?target=<t>` when set.
- `routes/resourceMgmt.js` storage-pool create accepts an optional cluster plan
  (per-member configs) and executes the target-aware sequence; single-config
  create path unchanged. Still admin-gated.

## Pure/testable core — `lib/storagePoolForm.js`

- `poolFormSchema(driver)` → `{ fields:[{key,label,type,default,immutable,help}], driver }`.
- `buildPoolConfig(driver, values)` → `{ name, driver, description, config:{…} }`
  (omits blanks; coerces bool/number; strips immutable keys on edit).
- `buildClusterCreate(driver, name, sharedValues, perMember)` → ordered call plan.
- `validatePoolForm(driver, values)` → `{ ok, errors }` (required keys per driver,
  name format, numeric size).

## UI

Resources dialog → **Storage** tab:
- **New pool** → driver picker → the driver's form (per-member rows when clustered
  + local driver).
- **Edit** → form pre-filled from the pool's current config, immutable fields
  locked.
- A small **"Raw config"** toggle remains as an escape hatch for exotic keys.
- Delete unchanged.

## Testing

- Unit-test `lib/storagePoolForm.js`: schema per driver; `buildPoolConfig`
  (blank omission, bool/number coercion, edit strips immutable); `validatePoolForm`
  (missing required, bad name/size); `buildClusterCreate` (local ⇒ per-member +
  final; ceph ⇒ single; standalone ⇒ single).
- Route tests (`supertest`, fake client): single-config create/update/delete
  still work; clustered create issues the per-member + final calls in order and
  rolls back on failure; admin-gating.
- Front-end via string-assertion (driver picker, per-driver field ids, per-member
  rows, immutable-locked edit).

## Gating

Admin (unchanged).

## Deployment

Standard GitOps: build/push a new `:vNN`, bump `k8s/incus-control/deployment.yaml`,
push main.

## Non-goals (Phase 1)

- Networks and profiles (Phases 2–3).
- Custom storage volumes and volume-level config.
- Modeling every obscure driver key (cover the meaningful ones per driver; the raw
  toggle covers the rest).
- Managing the host-side NFS mount (that's fstab/systemd on the node, outside Incus).
