# Incus Control — Profiles & Networks (Create + Manage)

**Date:** 2026-07-24
**Status:** Approved

## Goal

Let operators select **profiles** (multiple) and a **network** when creating an instance, and
**change profiles / add-remove network interfaces (NICs)** on existing containers and VMs.

## Background (verified against the live server)

- **Profiles**: an instance's `profiles` array (order matters; later overrides earlier).
  `default` (eth0 + root) and `bridgeprofile` (eth0) exist. `buildCreateSpec` already honors
  `body.profiles`. Verified: `PATCH /1.0/instances/{name}` with `{profiles:[…]}` **replaces**
  the list (sync 200).
- **Networks / NICs**: attached via a `nic` device. The shape depends on the network:
  - **managed** network → `{type:'nic', network:<name>, name:<if>}`
  - **unmanaged bridge** (this server's `br0`) → `{type:'nic', nictype:'bridged', parent:<name>, name:<if>}`
  - (physical interfaces are NOT offered — decided out of scope.)
  Verified: `PATCH {devices:{ethN:<nic>}}` **hot-adds** a NIC (sync 200); removal uses the
  full-config PUT (as with port devices). The default profile provides `eth0` (visible via
  `expanded_devices`, not instance-local).
- `GET …/resources` already returns `networks:[{name,type,managed,description}]` and
  `profiles:[{name,…}]` — used to populate the pickers (attachable = `managed || type==='bridge'`).

## Scope

**In:** profiles multi-select + optional primary-network pick on create; a consolidated
**Config** dialog on every tile to change profiles and add/remove NICs.

**Out (YAGNI):** physical/macvlan attachment; per-NIC advanced options (VLAN, MTU, IP);
removing a profile-inherited NIC from the instance (only instance-local NICs are removable);
reordering profiles beyond the selected set order.

## Design

### Backend

**`lib/nic.js`** (new, pure):

```js
export function nicDeviceFor(network, ifname) {
  const name = ifname || 'eth0';
  const dev = { type: 'nic', name };
  if (network && network.managed) dev.network = network.name;
  else if (network && network.type === 'bridge') { dev.nictype = 'bridged'; dev.parent = network.name; }
  else throw new Error(`network '${network && network.name}' is not attachable (managed or bridge only)`);
  return dev;
}

export function instanceNics(inst) {
  const own = (inst && inst.devices) || {};
  const all = (inst && (inst.expanded_devices || inst.devices)) || {};
  const nics = [];
  for (const [key, dev] of Object.entries(all)) {
    if (!dev || dev.type !== 'nic') continue;
    nics.push({ key, network: dev.network || dev.parent || '', name: dev.name || key, inherited: !(key in own) });
  }
  return nics;
}
```

**`routes/instances.js`** (operator-gated, via `clientFor` + `operator`):

- `GET …/instances/:name/net-config` → `{ profiles: <inst.profiles>, nics: instanceNics(inst) }`.
- `PUT …/instances/:name/profiles` `{ profiles: [...] }`:
  - Validate a non-empty array of non-empty strings, else **400**.
  - `patchInstance(name, { profiles })` (replaces). → `{ ok: true }`.
- `POST …/instances/:name/nics` `{ network, name? }`:
  - `name` (interface / device key) defaults `eth0`; must match `/^[A-Za-z0-9._-]+$/`, else **400**.
  - `getNetwork(network)` (unknown → **400** "unknown network"); `nicDeviceFor(net, name)`
    (non-attachable → **400**).
  - If `name in inst.devices` → **409** "interface already exists".
  - `patchInstance(name, { devices: { [name]: nic } })` → **201** `{ ok, key: name }`.
- `DELETE …/instances/:name/nics/:key`:
  - If the instance's own `devices[key]` is missing or not a `nic` → **404**.
  - Full-config PUT minus the device (`architecture, config, devices(minus key), ephemeral,
    profiles, description`) → 200 `{ ok }`.

**`routes/instances.js` create route** — after `buildCreateSpec` (which already sets
`spec.profiles` from `body.profiles`), if `body.network` is set: `getNetwork(body.network)`
(unknown → 400), then merge `spec.devices.eth0 = nicDeviceFor(net, 'eth0')` (non-attachable →
400) before `createInstance`.

Client already has `getNetwork`, `patchInstance`, `putInstance`, `getInstance`.

### Frontend

**Create dialog** — populate on open from `GET …/resources`:
- **Profiles**: a checkbox list (`#c-profiles`) of available profile names; `default` checked
  initially. On submit, `body.profiles = <checked names>` (omit if none → server default).
- **Network**: a `<select>` (`#c-network`) with a `(from profile)` blank option + attachable
  networks (`managed || type==='bridge'`). On submit, if chosen, `body.network = <name>`.

**Config dialog** (`#config-dialog`, one per tile via a new op-only **Config** button on
every tile):
- **Profiles** section: checkbox list of all profiles, checked = current (from `net-config`);
  **Save profiles** → `PUT …/profiles`, then refresh + `loadInstances`.
- **Networks** section: a table of current NICs (interface · network · Remove — Remove only
  for non-`inherited` rows; inherited rows show "(profile)"); an add form (network `<select>`
  of attachable networks + interface-name input, default `eth0`) → `POST …/nics`.
- Opens by fetching `GET …/resources` (available) + `GET …/net-config` (current) in parallel.
- All DOM via `createElement`/`textContent`; instance name + NIC key `encodeURIComponent`-ed.

### Error handling

Server authoritative: 400 invalid profiles/interface/network, 409 duplicate interface, 404
unknown NIC; Incus errors surface their message. Inline errors in each section; the
full-config PUT preserves other config on NIC removal.

### Testing

- `test/nic.test.js` — `nicDeviceFor` (managed → network; bridge → nictype/parent; non-
  attachable → throws; default ifname eth0) and `instanceNics` (parses nics, marks
  `inherited`, ignores non-nic devices).
- `test/instances-api.test.js` — net-config returns profiles + nics; PUT profiles patches
  (invalid → 400); POST nics adds (dup 409, bad network 400, bad name 400); DELETE nics
  removes via PUT / unknown 404; create with `profiles` + `network` yields spec.profiles +
  eth0 nic; viewer 403 on the mutations.
- `test/static.test.js` — assert `id="config-dialog"` and `id="c-profiles"`.
- Live: create with `bridgeprofile` + `br0`; on an existing instance, add `bridgeprofile`
  and a second NIC on `br0`, then remove it; confirm a viewer has no Config button.

## Deployment

Ships as image `:v29` via the established flow (podman build/push, bump
`k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout + live-verify).
