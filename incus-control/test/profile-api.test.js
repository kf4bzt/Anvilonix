import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function profClient(calls = []) {
  const client = {
    createProfile: async (body) => { calls.push(['create', body]); return {}; },
    getProfile: async () => ({ description: 'old', config: { 'limits.cpu': '2', 'image.os': 'ubuntu', 'boot.autostart': 'true' }, devices: {} }),
    updateProfile: async (name, body) => { calls.push(['update', name, body]); return {}; },
  };
  return async () => client;
}
async function seed(calls) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: profClient(calls) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves device types + curated config keys', async () => {
  const res = await (await loggedInAgent((await makeApp()).app)).get('/api/profile-schema');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.deviceTypes, ['nic', 'disk', 'gpu', 'proxy']);
  assert.ok(res.body.config.curated.includes('limits.cpu'));
  assert.ok(res.body.config.curated.includes('cloud-init.user-data'));
});

test('create assembles config (cpu/mem + advanced) and devices map', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/profiles`).send({
    name: 'web', description: 'd', cpu: '2', memory: '2GiB', config: { 'boot.autostart': 'true' },
    devices: [{ name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } }, { name: 'eth0', type: 'nic', values: { network: 'incusbr0' } }],
  });
  assert.equal(res.status, 201);
  const body = calls.find((c) => c[0] === 'create')[1];
  assert.equal(body.name, 'web');
  assert.equal(body.config['limits.cpu'], '2');
  assert.equal(body.config['limits.memory'], '2GiB');
  assert.equal(body.config['boot.autostart'], 'true');
  assert.equal(body.devices.root.type, 'disk');
  assert.equal(body.devices.eth0.network, 'incusbr0');
});

test('create sets cloud-init.* config keys from cloudInit* body fields, so a profile can carry a reusable cloud-init setup for both containers and VMs', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/profiles`).send({
    name: 'cloudinit-base', description: 'd',
    cloudInitUserData: '#cloud-config\npackages:\n  - htop',
    cloudInitNetworkConfig: 'version: 2',
    config: {}, devices: [],
  });
  assert.equal(res.status, 201);
  const body = calls.find((c) => c[0] === 'create')[1];
  assert.equal(body.config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
  assert.equal(body.config['cloud-init.network-config'], 'version: 2');
  assert.equal('cloud-init.vendor-data' in body.config, false);
});

test('edit merges config (preserves image.*/volatile.*) and sets devices', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/profiles/web`).send({ description: 'new', cpu: '4', memory: '', config: {}, devices: [] });
  assert.equal(res.status, 200);
  const body = calls.find((c) => c[0] === 'update')[2];
  assert.equal(body.config['limits.cpu'], '4');
  assert.equal(body.config['image.os'], 'ubuntu');    // protected preserved
  assert.ok(!('boot.autostart' in body.config));       // advanced key removed (not in new set)
  assert.deepEqual(body.devices, {});
});

test('validation + admin gating', async () => {
  const calls = []; const { app, admin, id } = await seed(calls);
  assert.equal((await admin.post(`/api/servers/${id}/profiles`).send({ name: 'p', devices: [{ name: 'd', type: 'disk', values: {} }] })).status, 400);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${id}/profiles`).send({ name: 'x', devices: [] })).status, 403);
});
