import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function setup(instances, { putFails = false } = {}) {
  const calls = [];
  const client = {
    getInstance: async (n) => { const i = instances[n]; if (!i) throw Object.assign(new Error('not found'), { statusCode: 404 }); return i; },
    renameInstance: async (n, to) => { calls.push([n, to]); return {}; },
    putInstance: async (n, body) => { if (putFails) throw Object.assign(new Error('put failed'), { statusCode: 500 }); calls.push(['put', n, body]); return {}; },
  };
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: async () => client });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, ad, calls, url: `/api/servers/${srv.body.id}/instances` };
}
const stopped = (uuid = 'u1') => ({ status: 'Stopped', config: { 'volatile.uuid': uuid } });

test('rename needs an administrator, valid names, the reviewed UUID, a stopped instance and a free target name', async () => {
  const x = await setup({ web: stopped(), run: { status: 'Running', config: { 'volatile.uuid': 'u2' } }, taken: stopped('u3') });
  const op = await loggedInAgent(x.app, 'pw', 'op');
  assert.equal((await op.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1' })).status, 403);
  for (const bad of [{ newName: '1bad' }, { newName: 'web' }, { newName: 'ok-name' }, { newName: 'ok-name', expectedUuid: '' }]) assert.equal((await x.ad.post(`${x.url}/web/rename`).send(bad)).status, 400);
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'other' })).status, 409);
  assert.equal((await x.ad.post(`${x.url}/run/rename`).send({ newName: 'run-old', expectedUuid: 'u2' })).status, 409);
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'taken', expectedUuid: 'u1' })).status, 409);
  assert.equal((await x.ad.post(`${x.url}/nope/rename`).send({ newName: 'n', expectedUuid: 'u' })).status, 404);
  assert.deepEqual(x.calls, []);
  const ok = await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1' });
  assert.equal(ok.status, 200);assert.deepEqual(x.calls, [['web', 'web-old']]);
});

const withMac = () => ({ status: 'Stopped', architecture: 'x86_64', profiles: ['default'], devices: { root: { type: 'disk' } }, ephemeral: false, description: 'd', config: { 'volatile.uuid': 'u1', 'volatile.eth0.hwaddr': '10:66:6a:cc:23:45', 'volatile.eth1.hwaddr': '10:66:6a:cc:23:46', 'volatile.eth0.host_name': 'veth1', 'limits.cpu': '2' } });

test('releaseMac clears only generated MAC addresses, before the rename', async () => {
  const x = await setup({ web: withMac() });
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1', releaseMac: true })).status, 200);
  assert.deepEqual(x.calls.map((c) => c[0]), ['put', 'web']);
  const body = x.calls[0][2];
  assert.deepEqual(body.config, { 'volatile.uuid': 'u1', 'volatile.eth0.host_name': 'veth1', 'limits.cpu': '2' });
  assert.deepEqual(body.devices, { root: { type: 'disk' } });
  assert.deepEqual(body.profiles, ['default']);
});

test('a plain rename leaves the MAC alone, and a bad releaseMac is refused', async () => {
  const x = await setup({ web: withMac() });
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1', releaseMac: 'yes' })).status, 400);
  assert.deepEqual(x.calls, []);
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1' })).status, 200);
  assert.deepEqual(x.calls, [['web', 'web-old']]);
});

test('releaseMac skips the config write when no MAC was generated yet', async () => {
  const x = await setup({ web: stopped() });
  assert.equal((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1', releaseMac: true })).status, 200);
  assert.deepEqual(x.calls, [['web', 'web-old']]);
});

test('if the MAC cannot be released the instance is not renamed', async () => {
  const x = await setup({ web: withMac() }, { putFails: true });
  assert.ok((await x.ad.post(`${x.url}/web/rename`).send({ newName: 'web-old', expectedUuid: 'u1', releaseMac: true })).status >= 500);
  assert.deepEqual(x.calls, []);
});
