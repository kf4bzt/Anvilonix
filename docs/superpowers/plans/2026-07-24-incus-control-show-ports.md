# Incus Control — Show Port Mappings on Instances Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each instance's host↔container port mappings (Incus proxy devices) on its tile.

**Architecture:** `projectInstance` parses proxy devices into a `ports` array; the list route already returns the full projected object, so it flows to the frontend automatically; `tile()` renders a Ports field when present.

**Tech Stack:** Node.js/Express ESM, `node:test`, native browser DOM (no build step).

## Global Constraints

- Parse each proxy device (`type === 'proxy'`) from `inst.expanded_devices || inst.devices || {}`.
- `listen`/`connect` format `<proto>:<addr>:<port>`: protocol = first colon-segment, port = last colon-segment.
- View model field: `ports: [{ host, container, protocol }]`, sorted by numeric host port; `[]` when none.
- Frontend tile displays each mapping as `<host>→<container>/<proto>`, joined by `, `, shown only when `ports.length > 0`.
- All tile text via the existing `field()` helper (`textContent`) — no `innerHTML`.

---

### Task 1: Parse proxy devices into `projectInstance().ports` (TDD)

**Files:**
- Modify: `incus-control/lib/instanceView.js`
- Test: `incus-control/test/instanceView.test.js`

**Interfaces:**
- Produces: `projectInstance(inst, serverName)` return object gains `ports: [{host, container, protocol}]` (sorted by numeric host port, `[]` when no proxy devices). Consumed by Task 2's `tile()`.

- [ ] **Step 1: Update the existing full-shape test and add new cases** — `incus-control/test/instanceView.test.js`

In the existing test `'maps image, created, ipv4, and core fields'`, add `ports: []` to the `deepEqual` expected object (it will otherwise fail once `projectInstance` returns the new field). The expected object becomes:

```js
  assert.deepEqual(out, {
    name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50',
    host: 'srv', createdAt: '2026-07-23T14:00:00Z', image: 'Debian bookworm amd64', category: 'container', memory: 52428800,
    ports: [],
  });
```

Then append these new tests at the end of the file:

```js
test('parses proxy devices into ports, sorted by host port; ignores non-proxy devices', () => {
  const out = projectInstance(base({
    config: { 'image.type': 'oci' },
    devices: {
      'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
      'port-udp-5353': { type: 'proxy', listen: 'udp:0.0.0.0:5353', connect: 'udp:127.0.0.1:53' },
      root: { type: 'disk', pool: 'default', path: '/' },
    },
  }), 's');
  assert.deepEqual(out.ports, [
    { host: '5353', container: '53', protocol: 'udp' },
    { host: '8080', container: '80', protocol: 'tcp' },
  ]);
});

test('reads proxy devices from expanded_devices when present', () => {
  const out = projectInstance(base({
    expanded_devices: { 'port-tcp-443': { type: 'proxy', listen: 'tcp:0.0.0.0:443', connect: 'tcp:127.0.0.1:8443' } },
  }), 's');
  assert.deepEqual(out.ports, [{ host: '443', container: '8443', protocol: 'tcp' }]);
});

test('no proxy devices yields an empty ports array; malformed proxy is skipped', () => {
  assert.deepEqual(projectInstance(base({ devices: { root: { type: 'disk' } } }), 's').ports, []);
  assert.deepEqual(projectInstance(base({ devices: { bad: { type: 'proxy', listen: 'tcp:0.0.0.0:8080' } } }), 's').ports, []); // no connect
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd incus-control && node --test test/instanceView.test.js`
Expected: FAIL — new `ports` assertions fail (field undefined) and/or the updated full-shape test fails until implemented.

- [ ] **Step 3: Implement the parsing in `lib/instanceView.js`**

Add a module-local helper above `projectInstance`:

```js
// 'tcp:0.0.0.0:8080' -> { proto:'tcp', port:'8080' }
function endpointPort(str) {
  const parts = String(str).split(':');
  return { proto: parts[0] || '', port: parts[parts.length - 1] || '' };
}

// Extract host<->container port mappings from an instance's proxy devices.
function instancePorts(inst) {
  const devices = (inst && (inst.expanded_devices || inst.devices)) || {};
  const ports = [];
  for (const dev of Object.values(devices)) {
    if (!dev || dev.type !== 'proxy' || !dev.listen || !dev.connect) continue;
    const listen = endpointPort(dev.listen);
    const connect = endpointPort(dev.connect);
    ports.push({ host: listen.port, container: connect.port, protocol: listen.proto });
  }
  ports.sort((a, b) => Number(a.host) - Number(b.host));
  return ports;
}
```

Then add `ports: instancePorts(inst),` to the object returned by `projectInstance` (after the `memory` field).

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd incus-control && node --test test/instanceView.test.js`
Expected: PASS (updated full-shape test + 3 new tests).

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && npm test`
Expected: all pass (any test that deep-equals a projected instance must still pass — check `instances-api`/tile-related tests; only `instanceView.test.js` asserts the full shape).

- [ ] **Step 6: Commit**

```bash
cd incus-control
git add lib/instanceView.js test/instanceView.test.js
git commit -m "feat(incus-control): expose instance proxy-device port mappings in the tile view model"
```

---

### Task 2: Render the Ports field on the tile

**Files:**
- Modify: `incus-control/public/app.js` (`tile()`)

**Interfaces:**
- Consumes: `inst.ports` (array of `{host, container, protocol}`) from Task 1.

- [ ] **Step 1: Add a port-formatting helper and render the field**

In `public/app.js`, inside `tile(inst)`, after the line that appends the fields block (the `t.append( field('Type', ...), ... field('Memory', ...) );` call), add a conditional Ports field. Concretely, add this helper near the top of `tile()` (after `const running = ...`):

```js
  const fmtPorts = (ports) => (ports || []).map((p) => `${p.host}→${p.container}/${p.protocol}`).join(', ');
```

Then, immediately after the existing `t.append( ... field('Memory', ...) );` block, add:

```js
  if (inst.ports && inst.ports.length) t.append(field('Ports', fmtPorts(inst.ports)));
```

(`field()` uses `textContent`, so no escaping concern.)

- [ ] **Step 2: Verify frontend syntax**

Run: `cd incus-control && node --check public/app.js`
Expected: no output (syntax OK).

- [ ] **Step 3: Run the full suite (guard against regressions)**

Run: `cd incus-control && npm test`
Expected: all pass (unchanged count — this is a frontend-only render change with no new test; the tile renderer has no unit-test harness in this repo, consistent with existing code).

- [ ] **Step 4: Commit**

```bash
cd incus-control
git add public/app.js
git commit -m "feat(incus-control): show port mappings on instance tiles"
```

---

## Deployment (controller, after both tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v21` → `:v22`.
2. `podman build -t 192.168.1.156:5000/incus-control:v22 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v22`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v22`; `kubectl rollout status`.
6. Live-verify: view an OCI container that has a port mapping; confirm its tile shows e.g. `8080→80/tcp`.

## Self-Review Notes

- **Spec coverage:** Task 1 = parse proxy devices into `ports` + unit tests; Task 2 = conditional Ports field on the tile. Deployment = ship + live-verify.
- **Shape consistency:** `{host, container, protocol}` (strings) produced in Task 1, consumed in Task 2's `fmtPorts`. Sorted by numeric host port.
- **Conditional render** mirrors the Memory field (shown only when present) — no blank rows on non-OCI tiles.
- **No new backend route** — the list route already returns the full projected object.
