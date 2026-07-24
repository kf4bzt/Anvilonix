# Incus Control — OCI Container Port Mapping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let operators map host↔container ports when creating an OCI/Docker container; each mapping becomes an Incus `proxy` device on the new instance.

**Architecture:** A new pure module `lib/ports.js` turns `[{host,container,protocol}]` into a proxy-device map; `buildCreateSpec` merges it into `spec.devices`; the create route returns 400 on invalid ports. The create dialog gains an OCI-only Ports section with add/remove rows, collected into `body.ports` on submit.

**Tech Stack:** Node.js/Express ESM, `node:test` + `supertest`, native browser DOM (no build step).

## Global Constraints

- Proxy device shape exactly: key `port-<proto>-<host>`, value `{ type: 'proxy', listen: '<proto>:0.0.0.0:<host>', connect: '<proto>:127.0.0.1:<container>' }`.
- Ports valid range: integers `1..65535`. Protocol is `'udp'` only when exactly `'udp'`, otherwise `'tcp'`.
- Ports section is OCI-only in the UI; the backend stays generic (honors any `body.ports`).
- Build all DOM from user input with `document.createElement` — never `innerHTML` with user data.
- Use existing helpers `$(sel)` and `api(method, path, body)` (throws `Error(json.error)` on non-2xx).
- Test harness: `makeApp({ users, clientFactory })`; `loggedInAgent(app, password='pw', username='admin')`; server registry seeded via `POST /api/servers`.

---

### Task 1: `lib/ports.js` — proxy-device builder (pure, unit-tested, TDD)

**Files:**
- Create: `incus-control/lib/ports.js`
- Test: `incus-control/test/ports.test.js`

**Interfaces:**
- Produces: `export function proxyDevicesFromPorts(ports)` → returns a devices map object; throws `Error` on invalid/duplicate ports. Consumed by Task 2's `buildCreateSpec`.

- [ ] **Step 1: Write the failing test** — `incus-control/test/ports.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxyDevicesFromPorts } from '../lib/ports.js';

test('single tcp mapping builds the expected proxy device', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: 8080, container: 80, protocol: 'tcp' }]), {
    'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
});

test('protocol defaults to tcp when omitted or unknown; udp honored', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: 53, container: 53, protocol: 'udp' }]), {
    'port-udp-53': { type: 'proxy', listen: 'udp:0.0.0.0:53', connect: 'udp:127.0.0.1:53' },
  });
  assert.deepEqual(proxyDevicesFromPorts([{ host: 90, container: 90, protocol: 'weird' }]), {
    'port-tcp-90': { type: 'proxy', listen: 'tcp:0.0.0.0:90', connect: 'tcp:127.0.0.1:90' },
  });
});

test('string port numbers are coerced', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: '8080', container: '80' }]), {
    'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
});

test('multiple mappings produce multiple devices', () => {
  const d = proxyDevicesFromPorts([
    { host: 8080, container: 80, protocol: 'tcp' },
    { host: 5353, container: 53, protocol: 'udp' },
  ]);
  assert.equal(Object.keys(d).length, 2);
  assert.ok(d['port-tcp-8080'] && d['port-udp-5353']);
});

test('fully-empty rows are skipped; non-array yields {}', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: '', container: '' }, { host: null, container: undefined }]), {});
  assert.deepEqual(proxyDevicesFromPorts(undefined), {});
  assert.deepEqual(proxyDevicesFromPorts('nope'), {});
});

test('out-of-range and non-numeric ports throw', () => {
  assert.throws(() => proxyDevicesFromPorts([{ host: 0, container: 80 }]), /invalid host port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 70000, container: 80 }]), /invalid host port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: 'abc' }]), /invalid container port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: 0 }]), /invalid container port/);
});

test('a row with only one side filled is invalid (throws), not skipped', () => {
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: '' }]), /invalid container port/);
});

test('duplicate host+protocol throws', () => {
  assert.throws(() => proxyDevicesFromPorts([
    { host: 8080, container: 80 },
    { host: 8080, container: 81 },
  ]), /duplicate host port/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd incus-control && node --test test/ports.test.js`
Expected: FAIL — cannot find module `../lib/ports.js`.

- [ ] **Step 3: Implement `incus-control/lib/ports.js`**

```js
// Build Incus `proxy` devices from create-dialog port mappings.
// Each mapping publishes a host port into the instance:
//   listen on the host (all interfaces), connect to 127.0.0.1 inside the instance.
const MIN_PORT = 1;
const MAX_PORT = 65535;

function toPort(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_PORT || n > MAX_PORT) {
    throw new Error(`invalid ${label} port: ${value}`);
  }
  return n;
}

const isBlank = (v) => v === '' || v === null || v === undefined;

export function proxyDevicesFromPorts(ports) {
  if (!Array.isArray(ports)) return {};
  const devices = {};
  for (const p of ports) {
    if (isBlank(p?.host) && isBlank(p?.container)) continue; // unfilled UI row
    const proto = p?.protocol === 'udp' ? 'udp' : 'tcp';
    const host = toPort(p?.host, 'host');
    const container = toPort(p?.container, 'container');
    const key = `port-${proto}-${host}`;
    if (key in devices) throw new Error(`duplicate host port: ${proto}/${host}`);
    devices[key] = {
      type: 'proxy',
      listen: `${proto}:0.0.0.0:${host}`,
      connect: `${proto}:127.0.0.1:${container}`,
    };
  }
  return devices;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd incus-control && node --test test/ports.test.js`
Expected: PASS (all cases).

- [ ] **Step 5: Commit**

```bash
cd incus-control
git add lib/ports.js test/ports.test.js
git commit -m "feat(incus-control): proxyDevicesFromPorts — build proxy devices from port maps"
```

---

### Task 2: Wire ports into create spec + route (TDD via API test)

**Files:**
- Modify: `incus-control/routes/instances.js` (import + `buildCreateSpec` + POST route try/catch)
- Test: `incus-control/test/instances-api.test.js` (add two cases)

**Interfaces:**
- Consumes: `proxyDevicesFromPorts` from `../lib/ports.js` (Task 1).
- Produces: create route now accepts `body.ports` and returns 400 on invalid ports; `spec.devices` includes proxy devices.

- [ ] **Step 1: Write the failing tests** — append to `incus-control/test/instances-api.test.js`

Add these two tests at the end of the file (they use a **local** fake that captures the full spec, so the shared `fakeFactory` is untouched):

```js
test('create with ports adds proxy devices merged with the root disk', async () => {
  let captured = null;
  const factory = async () => ({ createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({
    name: 'web', image: 'nginx', protocol: 'oci', disk: '10GiB',
    ports: [{ host: 8080, container: 80, protocol: 'tcp' }, { host: 5353, container: 53, protocol: 'udp' }],
  });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.devices['port-tcp-8080'], { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' });
  assert.deepEqual(captured.devices['port-udp-5353'], { type: 'proxy', listen: 'udp:0.0.0.0:5353', connect: 'udp:127.0.0.1:53' });
  assert.equal(captured.devices.root.type, 'disk'); // root disk still present
});

test('create with an invalid port returns 400 and never calls Incus', async () => {
  let called = false;
  const factory = async () => ({ createInstance: async () => { called = true; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({
    name: 'web', image: 'nginx', protocol: 'oci', ports: [{ host: 70000, container: 80 }],
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /invalid host port/);
  assert.equal(called, false);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — first test: `captured.devices` is undefined (no ports wired); second: status 201/500 not 400.

- [ ] **Step 3: Wire `routes/instances.js`**

At the top of the file, add the import next to the others:

```js
import { proxyDevicesFromPorts } from '../lib/ports.js';
```

Replace the `buildCreateSpec` devices line (currently:
`if (body.disk) spec.devices = { root: { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) } };`)
with a merged-devices block:

```js
  const devices = {};
  if (body.disk) devices.root = { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) };
  Object.assign(devices, proxyDevicesFromPorts(body.ports));
  if (Object.keys(devices).length) spec.devices = devices;
```

In the POST create route, wrap the spec build so a thrown port error becomes a 400. Replace:

```js
    const c = await clientFor(req, res); if (!c) return;
    await c.createInstance(buildCreateSpec(body));
    res.status(201).json({ ok: true, name: body.name });
```

with:

```js
    let spec;
    try { spec = buildCreateSpec(body); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    await c.createInstance(spec);
    res.status(201).json({ ok: true, name: body.name });
```

- [ ] **Step 4: Run the full API test file, then the whole suite**

Run: `cd incus-control && node --test test/instances-api.test.js && npm test`
Expected: the two new tests PASS; the existing create test (`['create', 'db']`) still PASS; full suite PASS.

- [ ] **Step 5: Commit**

```bash
cd incus-control
git add routes/instances.js test/instances-api.test.js
git commit -m "feat(incus-control): accept port mappings on create; 400 on invalid ports"
```

---

### Task 3: Create-dialog Ports section (OCI-only) + submit wiring

**Files:**
- Modify: `incus-control/public/index.html` (Ports section in `#create-form`)
- Modify: `incus-control/public/app.js` (`portRow`, `#c-add-port` wiring, `applySourceMode`, submit collection)
- Modify: `incus-control/test/static.test.js` (assert the new markup)

**Interfaces:**
- Consumes: existing `$`, `api`, `applySourceMode()` (line ~421), the create submit handler (line ~596), and the OCI create body shape (`body.protocol === 'oci'`).
- Produces: create submit sends `body.ports = [{ host, container, protocol }]` for OCI.

- [ ] **Step 1: Add the failing static assertions** — in `incus-control/test/static.test.js`, inside the existing `test('serves the SPA shell at /', ...)`, after the `id="users-dialog"` assertion:

```js
  assert.match(res.text, /id="c-ports-section"/);
  assert.match(res.text, /id="c-add-port"/);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="c-ports-section"` not found.

- [ ] **Step 3: Add the Ports section markup in `index.html`**

In `public/index.html`, inside `<form id="create-form" ...>`, immediately after the registry row
(`<label id="c-registry-row" class="hidden">Registry <input id="c-registry" value="https://docker.io" /></label>`),
add:

```html
      <div id="c-ports-section" class="hidden">
        <span class="ports-label">Ports (host → container)</span>
        <div id="c-ports"></div>
        <button type="button" id="c-add-port">+ Add port</button>
      </div>
```

- [ ] **Step 4: Add `portRow()` and helpers in `app.js`**

In `public/app.js`, add this block immediately before the `function applySourceMode() {` definition (line ~421):

```js
// --- OCI port mappings (create dialog) -----------------------------------
function portRow() {
  const row = document.createElement('div');
  row.className = 'port-row';

  const host = document.createElement('input');
  host.type = 'number'; host.min = '1'; host.max = '65535'; host.placeholder = 'host';
  host.className = 'port-host';

  const container = document.createElement('input');
  container.type = 'number'; container.min = '1'; container.max = '65535'; container.placeholder = 'container';
  container.className = 'port-container';
  // Convenience: filling container auto-fills an empty host port.
  container.addEventListener('input', () => { if (!host.value) host.value = container.value; });

  const proto = document.createElement('select');
  proto.className = 'port-proto';
  for (const p of ['tcp', 'udp']) {
    const o = document.createElement('option');
    o.value = p; o.textContent = p.toUpperCase();
    proto.append(o);
  }

  const remove = document.createElement('button');
  remove.type = 'button'; remove.textContent = '×'; remove.title = 'Remove';
  remove.addEventListener('click', () => row.remove());

  row.append(host, container, proto, remove);
  return row;
}

function collectPorts() {
  const rows = [];
  for (const row of document.querySelectorAll('#c-ports .port-row')) {
    const host = row.querySelector('.port-host').value.trim();
    const container = row.querySelector('.port-container').value.trim();
    if (host === '' && container === '') continue; // skip empty rows
    rows.push({ host, container, protocol: row.querySelector('.port-proto').value });
  }
  return rows;
}
```

- [ ] **Step 5: Toggle the Ports section in `applySourceMode()`**

In `applySourceMode()` (line ~421), after the existing `$('#c-registry-row').classList.toggle('hidden', !oci);` line, add:

```js
  $('#c-ports-section').classList.toggle('hidden', !oci);
  if (!oci) $('#c-ports').replaceChildren(); // don't submit hidden rows
```

- [ ] **Step 6: Wire the "+ Add port" button**

In the event-wiring section near the other `#c-source` / create wirings (line ~591), add:

```js
$('#c-add-port').addEventListener('click', () => $('#c-ports').append(portRow()));
```

- [ ] **Step 7: Send `ports` on OCI create submit**

In the `#create-form` submit handler (line ~596), in the `else if ($('#c-source').value === 'oci') {` branch, after `body.type = 'container';`, add:

```js
    body.ports = collectPorts();
```

- [ ] **Step 8: Verify frontend syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 9: Commit**

```bash
cd incus-control
git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): OCI create dialog port-mapping rows (host/container/proto)"
```

---

## Deployment (controller, after all tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v20` → `:v21`.
2. `podman build -t 192.168.1.156:5000/incus-control:v21 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v21`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v21`; `kubectl rollout status`.
6. Live-verify: create an OCI nginx with host 8080 → container 80 (TCP), start it, curl the host on 8080; try an invalid port (0 or 70000) and confirm the inline 400 error.

## Self-Review Notes

- **Spec coverage:** Task 1 = `lib/ports.js` validator/builder + unit tests; Task 2 = `buildCreateSpec` merge + route 400 + API tests; Task 3 = OCI-only Ports UI + submit + static test. Deployment section = ship + live-verify.
- **Device shape** consistent across plan (`port-<proto>-<host>`, `listen <proto>:0.0.0.0:<host>`, `connect <proto>:127.0.0.1:<container>`) in Task 1 impl, Task 1 tests, and Task 2 tests.
- **Empty-row semantics** consistent: both sides blank → skipped (frontend `collectPorts` and backend `proxyDevicesFromPorts`); one side blank → backend throws → 400.
- **XSS:** all rows via `createElement`; no `innerHTML`.
- **Function names** consistent: `proxyDevicesFromPorts`, `portRow`, `collectPorts`, `applySourceMode`.
