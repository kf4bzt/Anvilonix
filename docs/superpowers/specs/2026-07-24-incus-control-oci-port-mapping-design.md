# Incus Control — OCI Container Port Mapping Design

**Date:** 2026-07-24
**Status:** Approved

## Goal

Let the operator expose an OCI/Docker container's internal ports on the host when
creating it, by declaring host↔container port mappings in the create dialog. Each
mapping becomes an Incus `proxy` device on the new instance.

## Background

OCI/Docker app images (nginx, a web app, etc.) listen on internal ports that are not
reachable from the host/LAN unless forwarded. Incus's standard mechanism is a **proxy
device** on the instance:

```json
"port-tcp-8080": {
  "type": "proxy",
  "listen": "tcp:0.0.0.0:8080",     // host side (all interfaces)
  "connect": "tcp:127.0.0.1:80"      // inside the instance
}
```

With the default `bind=host`, the proxy listens on the host and forwards into the
instance — the documented pattern for publishing a container service. It works for OCI
containers.

`routes/instances.js:buildCreateSpec(body)` already assembles `spec.devices` (currently
just the root disk when `body.disk` is set), so proxy devices merge in cleanly.

## Decisions (confirmed with user)

- **Multiple mappings** per container (repeatable add/remove rows).
- **TCP and UDP**, per-row selector, default **TCP**.
- **OCI/Docker only** — the Ports section shows only when Source = Docker/OCI; the
  LXC/VM create flow is unchanged. (Proxy devices work for any type, so this is easy to
  extend later; the backend stays generic and simply honors any `ports` it receives.)

## Scope

**In:** a pure `lib/ports.js` validator/device-builder; wiring it into `buildCreateSpec`;
a 400 on invalid ports; a Ports section in the create dialog (OCI-only) with add/remove
rows (host, container, protocol); collecting rows into `body.ports` on submit; tests.

**Out (YAGNI):** editing ports on an existing instance (only at create time); binding to a
specific host interface (`listen` is always `0.0.0.0`); UDP+TCP on one row (add two rows);
`nat=true` proxy mode; port-in-use pre-checks (Incus reports conflicts at start).

## Design

### Backend

**`lib/ports.js`** (new, pure, exported):

```js
export function proxyDevicesFromPorts(ports) { /* … */ }
```

- Input: `ports` — anything; non-array → `{}`.
- For each entry `{ host, container, protocol }`:
  - Skip an entry where **both** host and container are empty/nullish (an unfilled UI row).
  - `protocol` → `'udp'` only when exactly `'udp'`, else `'tcp'`.
  - Coerce host/container with `Number`; require integer in `1..65535`, else
    `throw new Error('invalid host port: <v>')` / `'invalid container port: <v>'`.
  - Device key `port-<proto>-<host>`. If that key already exists →
    `throw new Error('duplicate host port: <proto>/<host>')`.
  - Device value `{ type: 'proxy', listen: '<proto>:0.0.0.0:<host>', connect: '<proto>:127.0.0.1:<container>' }`.
- Returns the devices map (`{}` when no valid entries).

**`routes/instances.js`:**

- `buildCreateSpec` builds a local `devices` object: set `devices.root` when `body.disk`
  (as today), then `Object.assign(devices, proxyDevicesFromPorts(body.ports))`, and assign
  `spec.devices = devices` only when non-empty. (`proxyDevicesFromPorts` may throw.)
- The POST create route wraps the `buildCreateSpec(body)` call in try/catch and returns
  `400 { error: e.message }` on a thrown validation error (before touching Incus).

### Frontend

**`public/index.html`** — inside `#create-form`, after the Registry row, add an OCI-only
Ports section:

```html
<div id="c-ports-section" class="hidden">
  <span class="ports-label">Ports (host → container)</span>
  <div id="c-ports"></div>
  <button type="button" id="c-add-port">+ Add port</button>
</div>
```

**`public/app.js`:**

- A `portRow()` builder creates a row: host `<input>` (numeric), container `<input>`
  (numeric), a protocol `<select>` (TCP/UDP), and a `×` remove button that removes the
  row. Filling the container port auto-fills an empty host port (convenience; editable).
- `#c-add-port` click → append a `portRow()` to `#c-ports`.
- `applySourceMode()` also toggles `#c-ports-section` hidden unless OCI. When switching
  **away** from OCI, clear `#c-ports` (so hidden rows aren't submitted).
- On create submit, when Source = OCI, read the rows into
  `body.ports = [{ host, container, protocol }]`, skipping rows where both host and
  container are blank. Non-OCI submits send no `ports`.
- All rows are built with `createElement` (no `innerHTML` with user input).

### Error handling

Server is authoritative: `proxyDevicesFromPorts` throws → route returns 400 with the
message, surfaced in `#create-error` (the existing create-error path). The client does no
port validation beyond leaving parsing to the browser number inputs; whatever it sends is
re-validated server-side.

### Testing

- `test/ports.test.js` — unit tests for `proxyDevicesFromPorts`: single tcp mapping →
  correct device; udp; multiple; both-empty row skipped; host/container out of range and
  non-numeric → throw; duplicate host+proto → throw; non-array → `{}`.
- `test/instances-api.test.js` — new cases via a local fake that captures the full create
  spec: POST with `ports` produces the expected proxy devices merged alongside the root
  disk; an out-of-range port → 400 and Incus `createInstance` never called.
- `test/static.test.js` — assert the served create dialog contains `id="c-ports-section"`
  and `id="c-add-port"`.
- Live: create an OCI container (e.g. nginx) with host 8080 → container 80, start it, and
  confirm the app answers on the host port; confirm an invalid port shows an inline error.

## Deployment

Ships as image `:v21` via the established flow (podman build/push to the in-cluster
registry, bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout
verify, live-verify).
