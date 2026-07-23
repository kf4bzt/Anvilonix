# Incus Control — IPv4 Column + OCI/Docker Containers Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (additive feature on the live app; current image `:v7`)
**Base:** Phase 1 + image browser (deployed)

## Context

Two additions to the instances/create surface:
1. **IPv4 column** — the instances table shows name/type/status but no address; users want the running instance's IPv4 at a glance.
2. **OCI/Docker containers** — create Docker/OCI application containers, not just LXC system containers/VMs.

Verified against the live server (`incus-lab01`, Incus **7.0.1**): the `instance_oci` / `instance_oci_entrypoint` / `oci_network_config` API extensions are present, so **no host prerequisite** is required for OCI. Instance network state (`GET /1.0/instances?recursion=2`) exposes each NIC's addresses as `{ family, scope, address }`; a running instance shows e.g. `eth0 → inet/global 192.168.1.140`.

## Goals

- An **IPv4** column in the instances table (blank when stopped or no global IPv4).
- Create **Docker/OCI containers** via a Source selector in the existing create dialog, with an editable registry (default Docker Hub).
- Reuse the existing create flow; no change to the LXC-image or local-image paths.

## Non-Goals

- No IPv6 column; no per-NIC / multi-address display (show the first global IPv4).
- No OCI image browsing/search (Docker Hub has no simplestreams catalog) — OCI images are typed manually.
- No OCI-as-VM (OCI is container-only).

## Architecture

### Backend

**`lib/instanceIPv4.js`** — `instanceIPv4(inst)` — **pure, unit-tested**. From `inst.state.network` (an object of `{ nic: { addresses: [{family, scope, address}] } }`), return the first address with `family === 'inet'` and `scope === 'global'`, skipping the `lo` interface; else `''`. Tolerates missing `state`/`network` (stopped instances) → `''`.

**`lib/incusClient.js`** — change `listInstances()` from `recursion=1` to **`recursion=2`** (so each instance carries `state.network`). No other method changes.

**`routes/instances.js`**:
- List route returns a **slim projection** per instance: `{ name, type, status, ipv4 }` (via `instanceIPv4`), instead of the raw (now heavier) instance objects. The frontend only uses these fields.
- `buildCreateSpec` gains an **OCI branch**. Source selection order:
  1. `body.imageFingerprint` → `{ type:'image', fingerprint }` (local)
  2. `body.protocol === 'oci'` → `{ type:'image', alias: body.image, server: body.imageServer || 'https://docker.io', protocol: 'oci' }`
  3. else → `{ type:'image', alias: body.image, server: body.imageServer || 'https://images.linuxcontainers.org', protocol: 'simplestreams' }`
- Type coercion: when `body.protocol === 'oci'`, `type` is forced to `'container'` (defensive; OCI can't be a VM), otherwise the existing container/virtual-machine logic.
- Create validation unchanged (`image` or `imageFingerprint` required).

### Frontend (`public/`)

- **Instances table**: add an `IPv4` header column; `row()` renders `inst.ipv4` (empty string shows blank). Column order: Name, Type, Status, **IPv4**, Actions.
- **Create dialog**: add a **Source** `<select id="c-source">` at the top with `linux` ("Linux image (LXC)") and `oci` ("Docker / OCI"); add a registry field `<input id="c-registry" value="https://docker.io">` (a labeled row, hidden unless OCI).
- **`applySourceMode()`** (called on source change + when opening the dialog): when `oci` — show the registry row, set the image field placeholder to a Docker image hint, and force+disable the type select to `container`; when `linux` — hide the registry row, re-enable the type select.
- **Interaction with the image browser**: a browser pick (remote/local) sets Source back to `linux` (and applies the mode); switching Source to `oci` clears `selectedImage`. Opening via "New instance" resets Source to `linux`.
- **Create submit** builds the body:
  - local pick → `imageFingerprint`
  - Source `oci` → `protocol:'oci'`, `image` from the field, `imageServer` from the registry field (or omit to default), `type:'container'`
  - else → `image` from the field (Linux alias)

## Data shapes

- Instance list item: `{ name, type, status, ipv4 }`.
- Create body additions: `protocol?: 'oci'`, `imageServer?` (registry for OCI or remote for LXC).

## Security & Testing

- No new routes; no new privileged surface. `recursion=2` is the same authenticated read path.
- **Tests** (`node --test`):
  - `instanceIPv4`: global IPv4 extracted; `lo`/link-local/IPv6 skipped; missing `state`/`network` → `''`; multiple NICs → first global inet.
  - `buildCreateSpec` OCI branch: `{ alias, server: default docker.io, protocol:'oci' }` and type forced to `container` even if `virtual-machine` requested; local + simplestreams branches unchanged (regression).
  - List route returns the slim `{ name, type, status, ipv4 }` shape (fake client returns a recursion=2-style instance with `state.network`).
  - Static test asserts the `c-source` + `c-registry` markup and an `IPv4` table header.

## Deployment

- No new k8s resources. Rebuild, bump tag `:v7 → :v8`, commit, ArgoCD syncs (Recreate).

## Open questions / follow-ups

- Later: IPv6 column toggle; show all addresses on an instance detail view; OCI entrypoint/env configuration; browse popular Docker images.
