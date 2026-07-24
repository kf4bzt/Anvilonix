# Incus Control — Manage Port Mappings on Existing Containers

**Date:** 2026-07-24
**Status:** Approved

## Goal

Let an operator view, add, and remove host↔container port mappings on an **existing**
OCI/Docker container (not only at create time), so a container like uptime-kuma can have
a port exposed without recreating it and losing data.

## Background

Port mappings are Incus `proxy` devices on the instance. Verified against the live server:

- **Add** = `PATCH /1.0/instances/{name}` with `{ devices: { <key>: {proxy…} } }` → sync,
  and **hot-plugs immediately** on a running container (applies on next start when stopped).
- **Remove** = PATCH cannot delete a device (it only merges), so removal needs a
  **full-config PUT**: GET the instance, drop the device from `devices`, PUT the instance
  back (preserving `architecture`, `config`, `devices`, `ephemeral`, `profiles`,
  `description`). Confirmed this removes the device cleanly.

Existing pieces reused: `lib/ports.js` (`proxyDevicesFromPorts` — validation + device shape),
`lib/instanceView.js` (`instancePorts` — parses proxy devices into `{host, container, protocol}`),
and `incusClient.patchInstance` (PATCH). The v22 tile already shows a `host→container/proto`
summary for any container that has mappings.

## Scope

**In:** view/add/remove port mappings on an existing container via new operator-gated
routes and a frontend Ports-manager dialog on OCI tiles.

**Out (YAGNI):** editing a mapping in place (remove + add instead); binding to a specific
host interface (always `0.0.0.0`); non-proxy device management; removing a
profile-inherited proxy (only the instance's own devices are removable); VMs/non-OCI in
the UI (backend stays generic).

## Design

### Backend

**`lib/ports.js`** — add a single-entry helper (reuses `proxyDevicesFromPorts` for validation):

```js
export function proxyDeviceEntry({ host, container, protocol } = {}) {
  const devices = proxyDevicesFromPorts([{ host, container, protocol }]);
  const keys = Object.keys(devices);
  if (keys.length === 0) throw new Error('host and container ports are required');
  return { key: keys[0], device: devices[keys[0]] };
}
```

(An empty/missing pair → `proxyDevicesFromPorts` returns `{}` → throws "required"; an
out-of-range/one-sided pair → `proxyDevicesFromPorts` throws "invalid host/container port".)

**`lib/instanceView.js`** — `instancePorts` becomes exported and each entry gains the device
`key` (needed to target a specific device for removal, and robust to non-app device names):

```js
export function instancePorts(inst) {
  const devices = (inst && (inst.expanded_devices || inst.devices)) || {};
  const ports = [];
  for (const [key, dev] of Object.entries(devices)) {
    if (!dev || dev.type !== 'proxy' || !dev.listen || !dev.connect) continue;
    const listen = endpointPort(dev.listen);
    const connect = endpointPort(dev.connect);
    ports.push({ key, host: listen.port, container: connect.port, protocol: listen.proto });
  }
  ports.sort((a, b) => Number(a.host) - Number(b.host));
  return ports;
}
```

`projectInstance` still returns `ports: instancePorts(inst)` — its entries now include `key`
(the tile summary uses only host/container/protocol, so display is unaffected).

**`lib/incusClient.js`** — add `putInstance(name, body)` → `PUT /1.0/instances/{name}`.

**`routes/instances.js`** — three instance-scoped routes (via existing `clientFor` + `operator`):

- `GET …/instances/:name/ports` (any authenticated user, matching the tile view) →
  `res.json(instancePorts(await c.getInstance(name)))`.
- `POST …/instances/:name/ports` (operator) `{host, container, protocol}`:
  - `proxyDeviceEntry(req.body)` in try/catch → 400 on invalid.
  - GET the instance; if `entry.key in inst.devices` → **409** "port mapping already exists".
  - `patchInstance(name, { devices: { [entry.key]: entry.device } })` → **201** `{ok, key}`.
- `DELETE …/instances/:name/ports/:key` (operator):
  - GET the instance; if the instance's **own** `devices[key]` is missing or not a proxy →
    **404** "port mapping not found".
  - `putInstance(name, { architecture, config, devices: <minus key>, ephemeral, profiles, description })`
    from the fetched instance → 200 `{ok}`.

Add/remove target the instance's **own** `devices` (a profile-inherited proxy shows in the
list but isn't removable from the instance → 404).

### Frontend

**Tile** — an operator-only **Ports** button, only on OCI tiles:
`if (inst.category === 'oci') btn('Ports', () => openPorts(inst.name));` (inside the existing
`op-only` actions row). The v22 `Ports` summary field stays.

**`#ports-dialog`** (structured like `#snapshots-dialog`):
- Title `Ports — <name>`, Close button.
- Add form (`#ports-add`): host (`number`), container (`number`), protocol select (TCP/UDP),
  Add button, inline `#ports-error`.
- Table (`#ports-table`): Host · Container · Protocol · Remove(×) per row; "No port mappings."
  when empty.

**`app.js`** — `openPorts(name)` / `loadPorts()` (GET) / `addPort(e)` (POST, then `loadPorts` +
`loadInstances`) / `removePort(key)` (confirm → DELETE, then `loadPorts` + `loadInstances`).
All rows via `createElement`/`textContent`; names and `key` are `encodeURIComponent`-ed in URLs.
Backend errors surface inline (add) / via `alert` (remove).

### Error handling

Server is authoritative: invalid ports → 400, duplicate → 409, unknown device → 404, and
any Incus failure surfaces its message. The full-config PUT preserves all other instance
config so removal never clobbers unrelated settings.

### Testing

- `test/ports.test.js` — `proxyDeviceEntry`: valid tcp → `{key, device}`; udp; both-empty →
  throws "required"; out-of-range → throws "invalid …port".
- `test/instanceView.test.js` — update existing port assertions to include `key`.
- `test/instances-api.test.js` — GET returns parsed mappings; POST adds (patchInstance called
  with the device) / duplicate → 409 / invalid → 400; DELETE removes (putInstance called with
  devices-minus-key and preserved config) / unknown key → 404; viewer forbidden (403) on
  POST/DELETE.
- `test/static.test.js` — assert `id="ports-dialog"`.
- Live: on a running OCI container, add `3001→3001`, confirm it appears on the tile and is
  reachable on the host; remove it and confirm it disappears.

## Deployment

Ships as image `:v25` via the established flow (podman build/push, bump
`k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout + live-verify).
