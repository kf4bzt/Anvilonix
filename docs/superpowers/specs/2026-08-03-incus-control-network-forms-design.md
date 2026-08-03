# Incus Control — Resource Forms, Phase 2: Network Forms

**Date:** 2026-08-03
**Status:** Approved (design)
**App:** `incus-control/`
**Epic:** Replace raw-config editing of storage/networks/profiles with driver/type-aware
forms. **Phase 1 (storage pools) shipped (:v50–v52).** This is **Phase 2 — Networks**.
Phase 3 = Profiles.

## Problem

Managed networks are still edited via the raw-JSON editor (`#resource-editor-dialog`, the
generic `resourceMgmt.js` create/update path). Replace that, for networks, with **full
per-type forms** — mirroring the storage-pool forms.

## Scope (Phase 2)

Full forms for network types: **bridge, ovn, macvlan, physical**. (sriov out of scope; the
raw toggle covers exotic keys.) These are Incus **managed** networks (`managed=true`);
unmanaged host interfaces like `br0` are not created here.

## Architecture (mirrors Phase 1)

- Reuse the existing admin CRUD, but replace the generic POST/PUT for **networks** with a
  dedicated, form-aware create/update (as done for storage-pools). GET/DELETE stay generic.
- Pure, unit-tested `lib/networkForm.js`: per-type **schema**, **config builder**,
  **validation**, and **cluster-create plan**.
- Schema served via `GET /api/network-schemas`; `public/app.js` renders forms from it and
  posts raw form values; the route builds the config/cluster calls server-side (no
  duplicated logic — same reason as storage: app.js can't import lib ESM).
- Incus remains the final validator; errors surface via the existing middleware.

## Per-type form fields

Common to all: `name`, `description` (+ `type` chosen on create, locked on edit).

- **bridge** — `ipv4.address` (`auto` | CIDR | `none`), `ipv4.nat` (bool),
  `ipv6.address`, `ipv6.nat` (bool), `dns.domain`, `bridge.mtu`.
- **ovn** — `network` (uplink parent network — **required**), `ipv4.address`, `ipv4.nat`,
  `ipv6.address`, `ipv6.nat`, `dns.domain`.
- **macvlan** — `parent` (physical iface — **required, per-member**), `mtu`, `vlan`.
- **physical** — `parent` (**required, per-member**), `ipv4.gateway`, `ipv6.gateway`,
  `mtu`, `vlan`.

Schema flags each field: type (text/number/bool/select), default, `immutable`, `perMember`,
`required`, help.

## Create vs Edit — immutability

Network **`type`** is immutable after creation (locked on edit; driver/type picker disabled).
Most network config is updatable live (Incus arbitrates; some changes require no attached
instances). Edit merges onto existing config (like storage) and never sends `type`.

## Cluster-aware creation

Same pattern as storage pools — in a cluster, **every** managed-network create needs the
per-member **pending** step (`POST /1.0/networks?target=<member>`) before the final
cluster-wide `POST` (no target):

- **macvlan / physical:** `parent` is **per-member** (interface names differ per node) →
  per-member rows carry `parent` (+ vlan/mtu shared).
- **bridge / ovn:** no per-member field, but the pending step is still required — send one
  per-member entry per member with empty per-member config, then the final create with the
  cluster-wide config (exactly like ceph).
- **Standalone:** single create, no pending step.

`buildNetworkCluster(type, name, sharedValues, perMember)` → ordered `{target|null, body}`
call plan; the route executes in order with best-effort rollback (`deleteNetwork`).

## API changes

- `incusClient.createNetwork(body, target?)` → `POST /1.0/networks[?target=t]`.
- `routes/resourceMgmt.js`: exclude `networks` from the generic POST/PUT; add dedicated
  network create (form contract `{ type, name, description, values, perMember }`, single or
  clustered, rollback) + update (`{ type, description, values }`, fetch existing →
  merge-edit → `updateNetwork`) + `GET /api/network-schemas`. Still admin-gated.

## Pure/testable core — `lib/networkForm.js`

- `NETWORK_TYPES = ['bridge','ovn','macvlan','physical']`.
- `networkFormSchema(type)` → `{ type, perMember, fields }`.
- `buildNetworkConfig(type, values, { edit, existing })` → `{ name?, type?, description, config }`.
- `validateNetworkForm(type, values)` → `{ ok, errors }` (name format; required keys —
  ovn `network`, macvlan/physical `parent`).
- `buildNetworkCluster(type, name, sharedValues, perMember)` → ordered call plan (pending +
  final; single when no members).

## UI

Resources dialog → **Networks** tab:
- **New** → type picker → the type's form (per-member `parent` rows for macvlan/physical when
  clustered; bridge/ovn get no per-member rows but still create cluster-wide).
- **Edit** → pre-filled, `type` locked.
- **Raw config** `<details>` escape hatch retained.
- **Destructive-ish note:** none needed (network create isn't disk-destructive), but keep a
  hint that changing an in-use network's addressing can disrupt attached instances.

## Testing

- Unit-test `lib/networkForm.js`: schema per type; `buildNetworkConfig` (blank omission,
  bool coercion, edit merge/immutable strip); `validateNetworkForm` (missing required per
  type); `buildNetworkCluster` (macvlan/physical → per-member parent + final; bridge/ovn →
  per-member pending w/ empty config + final; standalone → single).
- Route tests (supertest, fake client): single + clustered create issue the right calls in
  order, rollback on failure, edit merges, admin gating, `GET /api/network-schemas`.
- Front-end string-assertion (type picker, per-type field ids, per-member parent rows,
  clustered perMember derived from member list, immutable-locked edit).

## Deployment

Standard GitOps: build/push `:v53`, bump `k8s/incus-control/deployment.yaml`, push main,
hard-refresh ArgoCD, confirm pod.

## Non-goals

- sriov type; obscure per-type keys (raw toggle covers them).
- Profiles (Phase 3).
- Managing unmanaged host interfaces (e.g. `br0` on a node — that's host networking).
