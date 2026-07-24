# Incus Control — Show Port Mappings on Existing Instances

**Date:** 2026-07-24
**Status:** Approved

## Goal

Display the host↔container port mappings of already-created instances (in practice,
OCI/Docker containers) on their tiles, so the operator can see which ports each container
publishes without inspecting the raw config.

## Background

Port mappings are stored as Incus **proxy devices** on the instance:

```json
"port-tcp-8080": { "type": "proxy", "listen": "tcp:0.0.0.0:8080", "connect": "tcp:127.0.0.1:80" }
```

`listInstances` already fetches with `recursion=2`, so each instance object carries its
`devices` and `expanded_devices`. `lib/instanceView.js:projectInstance(inst, serverName)`
builds the tile view model; it currently ignores devices. The list route maps every
instance through `projectInstance` and returns the whole object, so a new field flows to
the frontend automatically.

## Scope

**In:** parse proxy devices into a `ports` array in `projectInstance`; render a **Ports**
field on the tile only when `ports.length > 0`.

**Out (YAGNI):** editing/removing ports on an existing instance; non-proxy device display;
showing the listen bind address (always `0.0.0.0` for our mappings); per-port live status.

## Design

### Backend — `lib/instanceView.js`

Add a `ports` field to the returned view model:

- Source devices from `inst.expanded_devices || inst.devices || {}` (covers instance-local
  and profile-inherited proxies).
- For each device whose `type === 'proxy'`, parse `listen` and `connect`. Both look like
  `<proto>:<addr>:<port>`; take the **first** colon-segment as protocol and the **last** as
  the port number (robust to the address in the middle). Produce
  `{ host: <listen port>, container: <connect port>, protocol: <listen proto> }`.
- Skip a proxy device missing `listen` or `connect`.
- Sort the resulting array by numeric host port (stable, predictable display order).
- Instances with no proxy devices → `ports: []`.

A small pure helper (module-local) parses one endpoint string:

```js
function endpointPort(str) {           // 'tcp:0.0.0.0:8080' -> { proto:'tcp', port:'8080' }
  const parts = String(str).split(':');
  return { proto: parts[0] || '', port: parts[parts.length - 1] || '' };
}
```

### Frontend — `public/app.js` `tile()`

- Add a helper to format ports: `8080→80/tcp` per mapping, joined with `, `.
- Render the **Ports** field via the existing `field(k, v)` builder **only when**
  `inst.ports && inst.ports.length` — consistent with how the Memory field is conditional.
  Place it after the Image field.
- All text via `textContent` (the `field` helper already does this) — no XSS.

### Error handling

Pure parsing; malformed/missing endpoints are skipped rather than throwing. The list route
is unchanged (it already returns the full projected object).

### Testing

- `test/instanceView.test.js` — add cases: a single proxy device → one parsed port; multiple
  proxies sorted by host port; a UDP proxy; an instance with no devices → `ports: []`; proxies
  read from `expanded_devices`; a non-proxy device (e.g. root disk) is ignored. Extend the
  existing `deepEqual` full-shape test to include `ports: []`.
- Live: view an OCI container that has a mapping; confirm the tile shows e.g. `8080→80/tcp`.

## Deployment

Ships as image `:v22` via the established flow (podman build/push to the in-cluster
registry, bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout
verify, live-verify).
