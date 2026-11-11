import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

const storageClient = {
  getProfile: async () => ({ devices: { root: { type: 'disk', path: '/', pool: 'local' } } }),
  getStoragePool: async () => ({ status: 'Created' }),
};

// Fake client factory: records calls and returns canned data. Server registry is seeded via the API.
function fakeFactory() {
  const calls = [];
  const client = {
    getProfile: async () => ({ devices: { root: { type: 'disk', path: '/', pool: 'local' } } }),
    getStoragePool: async () => ({ status: 'Created' }),
    listInstances: async () => [{ name: 'web', status: 'Running', type: 'container' }],
    getInstance: async (n) => ({ name: n, status: 'Running' }),
    instanceAction: async (n, a) => { calls.push(['action', n, a]); return { status: 'Success' }; },
    createInstance: async (spec) => { calls.push(['create', spec.name]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  const factory = async () => client;
  factory.calls = calls;
  return factory;
}

async function seededApp(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('viewer can list but not mutate; operator can act', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'val', role: 'viewer' }, { username: 'op', role: 'operator' }]);

  const viewer = await loggedInAgent(app, 'pw', 'val');
  const list = await viewer.get(`/api/servers/${serverId}/instances`);
  assert.equal(list.status, 200);
  assert.equal(list.body[0].name, 'web');
  assert.equal((await viewer.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'stop' })).status, 403);

  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'stop' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['action', 'web', 'stop']);
});

test('create validates name and body; unknown server 404s', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances`).send({ name: '1bad', image: 'debian/12' })).status, 400);
  const ok = await op.post(`/api/servers/${serverId}/instances`).send({ name: 'db', image: 'debian/12', type: 'container' });
  assert.equal(ok.status, 201);
  assert.deepEqual(factory.calls.at(-1), ['create', 'db']);

  assert.equal((await op.get(`/api/servers/does-not-exist/instances`)).status, 404);
});

test('unknown action is rejected', async () => {
  const { app, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'explode' })).status, 400);
});

test('successful instance actions, creation, and deletion invalidate the affected dashboard once', async () => {
  const { app, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/action`).send({ action: 'restart' })).status, 200);
  assert.deepEqual(invalidations, [serverId]);

  assert.equal((await op.post(`/api/servers/${serverId}/instances`).send({ name: 'db', image: 'debian/12' })).status, 201);
  assert.deepEqual(invalidations, [serverId, serverId]);

  assert.equal((await op.delete(`/api/servers/${serverId}/instances/web`)).status, 200);
  assert.deepEqual(invalidations, [serverId, serverId, serverId]);
});

test('instance reads, validation failures, and failed upstream writes do not invalidate the dashboard', async () => {
  const factory = async () => ({
    listInstances: async () => [],
    instanceAction: async () => {
      const error = new Error('upstream rejected action');
      error.statusCode = 502;
      error.expose = true;
      throw error;
    },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const base = `/api/servers/${created.body.id}/instances`;

  assert.equal((await admin.get(base)).status, 200);
  assert.equal((await admin.post(`${base}/web/action`).send({ action: 'explode' })).status, 400);
  assert.equal((await admin.post(`${base}/web/action`).send({ action: 'restart' })).status, 502);
  assert.deepEqual(invalidations, []);
});

test('every snapshot-relevant instance mutation invalidates once after its write completes', async () => {
  let currentMutation = null;
  const markMutationComplete = () => {
    assert.ok(currentMutation, 'an upstream mutation ran outside the expected request');
    currentMutation.complete = true;
  };
  const instance = {
    name: 'web',
    type: 'container',
    status: 'Running',
    architecture: 'x86_64',
    config: {},
    devices: {
      'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
      eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' },
      root: { type: 'disk', pool: 'default', path: '/' },
    },
    expanded_devices: { root: { type: 'disk', pool: 'default', path: '/' } },
    ephemeral: false,
    profiles: ['default'],
    description: '',
  };
  const factory = async () => ({
    getInstance: async () => instance,
    getNetwork: async () => ({ name: 'br0', type: 'bridge', managed: false }),
    execNonInteractive: async (_name, command) => (
      command.some((part) => typeof part === 'string' && part.includes('command -v'))
        ? { returnCode: 0, stdout: '/usr/bin/apt-get\n' }
        : { returnCode: 0, stdout: '2\n' }
    ),
    patchInstance: async () => { markMutationComplete(); return {}; },
    putInstance: async () => { markMutationComplete(); return {}; },
    moveInstance: async () => { markMutationComplete(); return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const serverId = created.body.id;
  const base = `/api/servers/${serverId}/instances/web`;
  const invalidations = [];
  const saveGuestUpdateEntry = app.locals.updatesStore.saveGuestUpdateEntry.bind(app.locals.updatesStore);
  app.locals.updatesStore.saveGuestUpdateEntry = async (...args) => {
    const result = await saveGuestUpdateEntry(...args);
    markMutationComplete();
    return result;
  };
  app.locals.dashboardSnapshotCache.invalidate = (id) => {
    assert.equal(currentMutation?.complete, true, `invalidated before ${currentMutation?.name} completed`);
    invalidations.push(id);
    currentMutation = null;
  };

  async function expectInvalidation(name, send, expectedStatus) {
    currentMutation = { name, complete: false };
    const response = await send();
    assert.equal(response.status, expectedStatus, name);
    assert.equal(currentMutation, null, `${name} did not invalidate`);
    assert.deepEqual(invalidations, Array(invalidations.length).fill(serverId));
  }

  await expectInvalidation('check updates', () => admin.post(`${base}/check-updates`), 200);
  await expectInvalidation('add port', () => admin.post(`${base}/ports`).send({ host: 8081, container: 81, protocol: 'tcp' }), 201);
  await expectInvalidation('delete port', () => admin.delete(`${base}/ports/port-tcp-8080`), 200);
  await expectInvalidation('assign profiles', () => admin.put(`${base}/profiles`).send({ profiles: ['default', 'app'] }), 200);
  await expectInvalidation('add nic', () => admin.post(`${base}/nics`).send({ network: 'br0', name: 'eth2' }), 201);
  await expectInvalidation('delete nic', () => admin.delete(`${base}/nics/eth1`), 200);
  await expectInvalidation('edit config', () => admin.put(`${base}/config`).send({ cpu: '2' }), 200);
  await expectInvalidation('resize disk', () => admin.put(`${base}/disk`).send({ size: '20GiB' }), 200);
  await expectInvalidation('move instance', () => admin.post(`${base}/move`).send({ target: 'node2' }), 200);
  assert.equal(invalidations.length, 9);
});

test('failed, invalid, and missing-resource instance mutations do not invalidate', async () => {
  const failed = (message, statusCode = 502) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.expose = true;
    return error;
  };
  const instance = {
    name: 'web',
    type: 'container',
    status: 'Running',
    architecture: 'x86_64',
    config: {},
    devices: {
      'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
      eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' },
      root: { type: 'disk', pool: 'default', path: '/' },
    },
    expanded_devices: { root: { type: 'disk', pool: 'default', path: '/' } },
    ephemeral: false,
    profiles: ['default'],
    description: '',
  };
  const factory = async () => ({
    getInstance: async () => instance,
    getNetwork: async () => ({ name: 'br0', type: 'bridge', managed: false }),
    execNonInteractive: async (_name, command) => (
      command.some((part) => typeof part === 'string' && part.includes('command -v'))
        ? { returnCode: 0, stdout: '/usr/bin/apt-get\n' }
        : { returnCode: 0, stdout: '2\n' }
    ),
    patchInstance: async () => { throw failed('patch rejected'); },
    putInstance: async () => { throw failed('put rejected'); },
    moveInstance: async () => { throw failed('move rejected'); },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${created.body.id}/instances/web`;
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  app.locals.updatesStore.saveGuestUpdateEntry = async () => { throw failed('update persistence rejected', 503); };

  assert.equal((await admin.post(`${base}/check-updates`)).status, 503);
  assert.equal((await admin.post(`${base}/ports`).send({ host: 8081, container: 81 })).status, 502);
  assert.equal((await admin.delete(`${base}/ports/port-tcp-8080`)).status, 502);
  assert.equal((await admin.delete(`${base}/ports/port-tcp-9999`)).status, 404);
  assert.equal((await admin.put(`${base}/profiles`).send({ profiles: ['default', 'app'] })).status, 502);
  assert.equal((await admin.post(`${base}/nics`).send({ network: 'br0', name: 'eth2' })).status, 502);
  assert.equal((await admin.delete(`${base}/nics/eth1`)).status, 502);
  assert.equal((await admin.delete(`${base}/nics/eth9`)).status, 404);
  assert.equal((await admin.put(`${base}/config`).send({ cpu: '2' })).status, 502);
  assert.equal((await admin.put(`${base}/disk`).send({ size: '20GiB' })).status, 502);
  assert.equal((await admin.put(`${base}/disk`).send({ size: 'invalid' })).status, 400);
  assert.equal((await admin.post(`${base}/move`).send({ target: 'node2' })).status, 502);
  assert.equal((await admin.post(`${base}/move`).send({ target: 'bad target' })).status, 400);
  assert.deepEqual(invalidations, []);
});

test('incus client errors surface with their status code, not a flat 500', async () => {
  const factory = async () => ({
    getInstance: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/ghost`);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, 'not found');
});

test('exposed upstream (Incus) 5xx errors surface their message, not a flat 500', async () => {
  const factory = async () => ({
    listInstances: async () => {
      const e = new Error('server certificate fingerprint mismatch — check the pinned fingerprint for this server');
      e.statusCode = 502; e.expose = true; throw e;
    },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances`);
  assert.equal(res.status, 502);
  assert.match(res.body.error, /fingerprint mismatch/);
});

test('genuine internal 5xx errors stay generic (no message leak)', async () => {
  const factory = async () => ({
    listInstances: async () => { throw new Error('secret internal detail'); },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances`);
  assert.equal(res.status, 500);
  assert.equal(res.body.error, 'internal server error');
});

test('create from a LOCAL image uses a fingerprint source (no remote server)', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'db', imageFingerprint: 'deadbeef', type: 'container' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.source, { type: 'image', fingerprint: 'deadbeef' });
});

test('VM create adds the agent:config disk (required for VMs to start)', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'vm1', imageFingerprint: 'deadbeef', type: 'virtual-machine' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.devices.agent, { source: 'agent:config', type: 'disk' });
});

test('container create does NOT get an agent:config disk', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'ct1', imageFingerprint: 'deadbeef', type: 'container' });
  assert.equal(captured.devices, undefined);
});

test('VM create keeps a user-defined config device instead of overwriting it', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  // a VM with an explicit root disk on a pool still gets the agent:config drive too
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'vm2', imageFingerprint: 'deadbeef', type: 'virtual-machine', pool: 'incus', disk: '10GiB' });
  assert.deepEqual(captured.devices.agent, { source: 'agent:config', type: 'disk' });
  assert.equal(captured.devices.root.pool, 'incus');
});

test('create from a REMOTE alias still uses a simplestreams source', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'web', image: 'debian/12', type: 'container' });
  assert.equal(captured.source.alias, 'debian/12');
  assert.equal(captured.source.server, 'https://images.linuxcontainers.org');
  assert.equal(captured.source.type, 'image');
});

test('delete stops a running instance first, then deletes', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'web', status: 'Running' }),
    instanceAction: async (n, a, o) => { calls.push(['action', n, a, o.force]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.delete(`/api/servers/${srv.body.id}/instances/web`);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [['action', 'web', 'stop', true], ['delete', 'web']]);
});

test('delete does not stop an already-stopped instance', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'web', status: 'Stopped' }),
    instanceAction: async () => { calls.push('action'); return {}; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.delete(`/api/servers/${srv.body.id}/instances/web`);
  assert.deepEqual(calls, [['delete', 'web']]);
});

test('delete tolerates a stale Running status: stop reports already-stopped, delete still runs', async () => {
  // OCI/app containers whose process has exited can report status "Running" while Incus
  // considers them already stopped; the pre-delete force-stop then errors. Delete must proceed.
  let deleted = false;
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('The instance is already stopped'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.delete(`/api/servers/${srv.body.id}/instances/k`);
  assert.equal(res.status, 200);
  assert.equal(deleted, true);
});

test('delete still surfaces a stop failure that is NOT already-stopped', async () => {
  let deleted = false;
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('permission denied'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.delete(`/api/servers/${srv.body.id}/instances/k`);
  assert.equal(res.status, 502);
  assert.equal(deleted, false);
});

test('create requires an image alias or a fingerprint', async () => {
  const factory = async () => ({ ...storageClient, createInstance: async () => ({ status: 'Success' }) });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  assert.equal((await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'x', type: 'container' })).status, 400);
});

test('create an OCI container uses an oci source (default docker.io) and forces type container', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'nginx', image: 'nginx', protocol: 'oci', type: 'virtual-machine' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.source, { type: 'image', alias: 'nginx', server: 'https://docker.io', protocol: 'oci' });
  assert.equal(captured.type, 'container'); // VM request ignored for OCI
});

test('OCI create honors a custom registry', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'app', image: 'org/app:1', protocol: 'oci', imageServer: 'https://ghcr.io' });
  assert.equal(captured.source.server, 'https://ghcr.io');
  assert.equal(captured.source.protocol, 'oci');
});

test('instances list returns the projected shape (ipv4/host/created/image/category)', async () => {
  const factory = async () => ({
    listInstances: async () => [{
      name: 'web', type: 'container', status: 'Running', created_at: '2026-07-23T14:00:00Z', location: 'none',
      expanded_devices: { eth0: { type: 'nic', network: 'br0', name: 'eth0' } },
      config: { 'image.description': 'Debian bookworm amd64', 'image.type': 'squashfs' },
      state: { network: {
        eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] },
        lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] },
      }, memory: { usage: 12345 } },
    }],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'tardis', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body[0], {
    name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50',
    host: 'tardis', createdAt: '2026-07-23T14:00:00Z', image: 'Debian bookworm amd64', category: 'container', memory: 12345,
    cpu: 0,
    diskUsed: 0,
    diskTotal: 0,
    ports: [],
    nics: [{ name: 'eth0', network: 'br0', parent: '' }],
  });
});

test('create with ports adds proxy devices merged with the root disk', async () => {
  let captured = null;
  const factory = async () => ({ ...storageClient, createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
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
  const factory = async () => ({ ...storageClient, createInstance: async () => { called = true; return { status: 'Success' }; } });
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

test('GET ports returns the instance proxy mappings', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' } } }),
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/ports`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, [{ key: 'port-tcp-8080', host: '8080', container: '80', protocol: 'tcp' }]);
});

test('POST ports adds a proxy device via PATCH; duplicate 409; invalid 400', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' } } }),
    patchInstance: async (n, body) => { calls.push(['patch', n, body]); return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;

  const ok = await ad.post(base).send({ host: 9090, container: 90, protocol: 'tcp' });
  assert.equal(ok.status, 201);
  assert.deepEqual(calls.at(-1), ['patch', 'k', { devices: { 'port-tcp-9090': { type: 'proxy', listen: 'tcp:0.0.0.0:9090', connect: 'tcp:127.0.0.1:90' } } }]);

  assert.equal((await ad.post(base).send({ host: 8080, container: 80, protocol: 'tcp' })).status, 409); // dup key exists
  assert.equal((await ad.post(base).send({ host: 70000, container: 80 })).status, 400); // invalid
});

test('DELETE ports removes the device via full-config PUT; unknown key 404', async () => {
  let put = null;
  const inst = { name: 'k', architecture: 'x86_64', config: { 'limits.cpu': '2' }, ephemeral: false, profiles: ['default'], description: 'd',
    devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' }, root: { type: 'disk' } } };
  const factory = async () => ({
    getInstance: async () => inst,
    putInstance: async (n, body) => { put = body; return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;

  const ok = await ad.delete(`${base}/port-tcp-8080`);
  assert.equal(ok.status, 200);
  assert.equal('port-tcp-8080' in put.devices, false); // removed
  assert.equal(put.devices.root.type, 'disk');         // other device preserved
  assert.deepEqual(put.config, { 'limits.cpu': '2' });  // config preserved
  assert.equal(put.profiles[0], 'default');

  assert.equal((await ad.delete(`${base}/port-tcp-9999`)).status, 404); // unknown key
});

test('viewer cannot add or remove ports (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', devices: {} }), patchInstance: async () => ({}), putInstance: async () => ({}) });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;
  assert.equal((await val.post(base).send({ host: 80, container: 80 })).status, 403);
  assert.equal((await val.delete(`${base}/port-tcp-80`)).status, 403);
});

test('GET logs returns category-specific tabs, including a raw-file tab only when Incus actually reports the file', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'container', status: 'Running', config: {} }),
    listLogs: async () => ['/1.0/instances/k/logs/lxc.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    category: 'container',
    tabs: [{ source: 'console', label: 'Console output' }, { source: 'lxc.log', label: 'Startup' }],
  });
});

test('GET logs omits the startup/hardware tab when Incus has not reported that file yet', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'virtual-machine', status: 'Stopped', config: {} }),
    listLogs: async () => [],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'vm', tabs: [{ source: 'console', label: 'Boot output' }] });
});

test('GET logs for a VM lists console + qemu.log tabs when both are reported', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'virtual-machine', status: 'Running', config: {} }),
    listLogs: async () => ['/1.0/instances/k/logs/qemu.log', '/1.0/instances/k/logs/qemu.early.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, {
    category: 'vm',
    tabs: [{ source: 'console', label: 'Boot output' }, { source: 'qemu.log', label: 'Hardware' }],
  });
});

test('GET logs for an OCI instance only offers the combined console tab, even if lxc.log is reported', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'container', status: 'Running', config: { 'image.type': 'oci' } }),
    listLogs: async () => ['/1.0/instances/k/logs/lxc.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'oci', tabs: [{ source: 'console', label: 'Console (stdout/stderr)' }] });
});

test('GET logs degrades to a console-only container view when getInstance and listLogs both fail', async () => {
  const factory = async () => ({
    getInstance: async () => { throw new Error('boom'); },
    listLogs: async () => { throw new Error('boom'); },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'container', tabs: [{ source: 'console', label: 'Console output' }] });
});

test('GET logs/:source returns console + file content; invalid source 400', async () => {
  const factory = async () => ({ getConsoleLog: async () => 'CONSOLE OUT', getLogFile: async (n, f) => `FILE ${f}` });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/logs`;
  assert.equal((await ad.get(`${base}/console`)).body.content, 'CONSOLE OUT');
  assert.equal((await ad.get(`${base}/lxc.log`)).body.content, 'FILE lxc.log');
  assert.equal((await ad.get(`${base}/bad!source`)).status, 400);
});

test('viewer cannot read logs (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', type: 'container', config: {} }), listLogs: async () => [], getConsoleLog: async () => 'x' });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const base = `/api/servers/${srv.body.id}/instances/k/logs`;
  assert.equal((await val.get(base)).status, 403);
  assert.equal((await val.get(`${base}/console`)).status, 403);
});

test('GET net-config returns profiles + parsed nics', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', profiles: ['default'], devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } }, expanded_devices: { eth0: { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' }, eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } } }) });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/net-config`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.profiles, ['default']);
  assert.equal(res.body.nics.length, 2);
  assert.equal(res.body.nics.find((n) => n.key === 'eth0').inherited, true);
});

test('PUT profiles patches the instance; invalid 400', async () => {
  const calls = [];
  const factory = async () => ({ patchInstance: async (n, b) => { calls.push(b); return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/profiles`;
  assert.equal((await ad.put(base).send({ profiles: ['default', 'bridgeprofile'] })).status, 200);
  assert.deepEqual(calls.at(-1), { profiles: ['default', 'bridgeprofile'] });
  assert.equal((await ad.put(base).send({ profiles: [] })).status, 400);
  assert.equal((await ad.put(base).send({ profiles: 'x' })).status, 400);
});

test('POST nics adds a nic; dup 409; bad network 400; bad name 400', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { eth0: { type: 'nic', name: 'eth0' } } }),
    getNetwork: async (n) => (n === 'br0' ? { name: 'br0', type: 'bridge', managed: false } : (() => { const e = new Error('not found'); e.statusCode = 404; throw e; })()),
    patchInstance: async (nm, b) => { calls.push(b); return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/nics`;
  const ok = await ad.post(base).send({ network: 'br0', name: 'eth1' });
  assert.equal(ok.status, 201);
  assert.deepEqual(calls.at(-1), { devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } } });
  assert.equal((await ad.post(base).send({ network: 'br0', name: 'eth0' })).status, 409); // dup interface
  assert.equal((await ad.post(base).send({ network: 'nope', name: 'eth2' })).status, 400); // unknown network
  assert.equal((await ad.post(base).send({ network: 'br0', name: 'bad name' })).status, 400); // bad iface
});

test('DELETE nics removes via full-config PUT; unknown 404', async () => {
  let put = null;
  const inst = { name: 'k', architecture: 'x86_64', config: { 'limits.cpu': '2' }, ephemeral: false, profiles: ['default'], description: 'd',
    devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, root: { type: 'disk' } } };
  const factory = async () => ({ getInstance: async () => inst, putInstance: async (n, b) => { put = b; return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/nics`;
  assert.equal((await ad.delete(`${base}/eth1`)).status, 200);
  assert.equal('eth1' in put.devices, false);
  assert.equal(put.devices.root.type, 'disk');
  assert.deepEqual(put.profiles, ['default']);
  assert.equal((await ad.delete(`${base}/eth9`)).status, 404);
});

test('create honors profiles + network (adds eth0 nic)', async () => {
  let captured = null;
  const factory = async () => ({
    ...storageClient,
    getNetwork: async () => ({ name: 'br0', type: 'bridge', managed: false }),
    createInstance: async (spec) => { captured = spec; return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'web', image: 'debian/12', type: 'container', profiles: ['default', 'bridgeprofile'], network: 'br0' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.profiles, ['default', 'bridgeprofile']);
  assert.deepEqual(captured.devices.eth0, { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' });
});

test('viewer cannot change profiles or nics (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', devices: {} }), patchInstance: async () => ({}), putInstance: async () => ({}), getNetwork: async () => ({ name: 'br0', type: 'bridge' }) });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const b = `/api/servers/${srv.body.id}/instances/k`;
  assert.equal((await val.put(`${b}/profiles`).send({ profiles: ['default'] })).status, 403);
  assert.equal((await val.post(`${b}/nics`).send({ network: 'br0' })).status, 403);
  assert.equal((await val.delete(`${b}/nics/eth1`)).status, 403);
});

test('POST .../check-updates runs the probe for a running instance and upserts the store', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async (n) => ({ name: n, status: 'Running' }),
    execNonInteractive: async (name, command) => {
      calls.push(command);
      if (command.some((c) => typeof c === 'string' && c.includes('command -v'))) return { returnCode: 0, stdout: '/usr/bin/apt-get\n' };
      return { returnCode: 0, stdout: '4\n' };
    },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 200);
  assert.equal(res.body.pending, 4);
  assert.equal(res.body.available, true);
  assert.equal(calls.length, 2); // detect + count
  const updates = await ad.get('/api/updates');
  assert.equal(updates.body.guestUpdates[srv.body.id].web.pending, 4);
});

test('POST .../check-updates on a stopped instance returns 400 without executing anything', async () => {
  const calls = [];
  const factory = async () => ({ getInstance: async (n) => ({ name: n, status: 'Stopped' }), execNonInteractive: async (...a) => { calls.push(a); return { returnCode: 0, stdout: '' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('POST .../check-updates is operator-role (viewer forbidden)', async () => {
  const factory = async () => ({ getInstance: async (n) => ({ name: n, status: 'Running' }), execNonInteractive: async () => ({ returnCode: 0, stdout: '' }) });
  const { app } = await makeApp({ clientFactory: factory, users: [{ username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.post(`/api/servers/${srv.body.id}/instances/web/check-updates`);
  assert.equal(res.status, 403);
});

test('GET .../template-spec derives a template spec from the raw instance (works for a stopped instance too)', async () => {
  const factory = async () => ({
    getInstance: async (n) => ({
      name: n, type: 'container', status: 'Stopped',
      config: { 'volatile.base_image': 'fp123', 'limits.cpu': '1' },
      profiles: ['default'],
      expanded_devices: { 'port-tcp-80': { type: 'proxy', listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' } },
    }),
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/web/template-spec`);
  assert.equal(res.status, 200);
  assert.equal(res.body.imageFingerprint, 'fp123');
  assert.equal(res.body.cpu, '1');
  assert.deepEqual(res.body.profiles, ['default']);
  assert.deepEqual(res.body.ports, [{ host: '80', container: '80', protocol: 'tcp' }]);
});

test('GET .../template-spec is operator-role (viewer forbidden)', async () => {
  const factory = async () => ({ getInstance: async (n) => ({ name: n, type: 'container', config: {}, profiles: [], expanded_devices: {} }) });
  const { app } = await makeApp({ clientFactory: factory, users: [{ username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${srv.body.id}/instances/web/template-spec`);
  assert.equal(res.status, 403);
});

test('PUT .../disk merges size onto the existing (possibly profile-inherited) root device, and clears it on blank', async () => {
  const calls = [];
  const inst = { name: 'k', expanded_devices: { root: { type: 'disk', pool: 'default', path: '/' } }, devices: {} };
  const factory = async () => ({ getInstance: async () => inst, patchInstance: async (n, b) => { calls.push(b); return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/disk`;
  const res = await ad.put(base).send({ size: '20GiB' });
  assert.equal(res.status, 200);
  assert.deepEqual(calls.at(-1), { devices: { root: { type: 'disk', pool: 'default', path: '/', size: '20GiB' } } });

  const clear = await ad.put(base).send({ size: '' });
  assert.equal(clear.status, 200);
  assert.deepEqual(calls.at(-1), { devices: { root: { type: 'disk', pool: 'default', path: '/' } } });
});

test('PUT .../disk rejects an invalid size and never patches', async () => {
  const calls = [];
  const factory = async () => ({ getInstance: async () => ({ name: 'k', expanded_devices: { root: { type: 'disk' } } }), patchInstance: async (n, b) => { calls.push(b); return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.put(`/api/servers/${srv.body.id}/instances/k/disk`).send({ size: 'not-a-size' });
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('PUT .../disk rejects when the instance has no disk-type root device', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', expanded_devices: { root: { type: 'none' } } }) });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.put(`/api/servers/${srv.body.id}/instances/k/disk`).send({ size: '20GiB' });
  assert.equal(res.status, 400);
});

test('PUT .../disk is operator-role (viewer forbidden)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', expanded_devices: { root: { type: 'disk' } } }), patchInstance: async () => ({}) });
  const { app } = await makeApp({ clientFactory: factory, users: [{ username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.put(`/api/servers/${srv.body.id}/instances/k/disk`).send({ size: '20GiB' });
  assert.equal(res.status, 403);
});
