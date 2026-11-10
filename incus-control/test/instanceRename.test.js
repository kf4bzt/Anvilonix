import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function setup(instances) {
  const calls = [];
  const client = {
    getInstance: async (n) => { const i = instances[n]; if (!i) throw Object.assign(new Error('not found'), { statusCode: 404 }); return i; },
    renameInstance: async (n, to) => { calls.push([n, to]); return {}; },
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
