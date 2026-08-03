import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function netClient(calls = []) {
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); return {}; },
    getNetwork: async () => ({ description: 'old', config: { 'ipv4.address': '10.0.0.1/24', 'ipv4.nat': 'true' } }),
    updateNetwork: async (name, body) => { calls.push(['update', name, body]); return {}; },
    deleteNetwork: async (name) => { calls.push(['delete', name]); return {}; },
  };
  return async () => client;
}
async function seed(calls) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: netClient(calls) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves the network types', async () => {
  const { app } = await makeApp();
  const res = await (await loggedInAgent(app)).get('/api/network-schemas');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.types, ['bridge', 'ovn', 'macvlan', 'physical']);
});

test('clustered bridge create: per-member pending (empty) then final', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/networks`).send({ type: 'bridge', name: 'br', values: { 'ipv4.address': 'auto', 'ipv4.nat': true }, perMember: [{ target: 'n1', values: {} }, { target: 'n2', values: {} }] });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['n1', 'n2', null]);
  assert.equal(creates[2][2].config['ipv4.address'], 'auto');
});

test('macvlan clustered create carries per-member parent; validation + admin gating', async () => {
  const calls = []; const { app, admin, id } = await seed(calls);
  const ok = await admin.post(`/api/servers/${id}/networks`).send({ type: 'macvlan', name: 'm', values: { mtu: '9000' }, perMember: [{ target: 'n1', values: { parent: 'ens18' } }, { target: 'n2', values: { parent: 'eth0' } }] });
  assert.equal(ok.status, 201);
  assert.equal(calls.find((c) => c[1] === 'n1')[2].config.parent, 'ens18');
  assert.equal((await admin.post(`/api/servers/${id}/networks`).send({ type: 'macvlan', name: 'm2', values: {} })).status, 400); // needs parent
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${id}/networks`).send({ type: 'bridge', name: 'x', values: {} })).status, 403);
});

test('create rolls back (deleteNetwork) when a step fails', async () => {
  const calls = [];
  const client = async () => ({
    createNetwork: async (_b, target) => { calls.push(['create', target || null]); if (target === 'n2') throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteNetwork: async (n) => { calls.push(['delete', n]); },
  });
  const { app } = await makeApp({ clientFactory: client });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  const res = await admin.post(`/api/servers/${id}/networks`).send({ type: 'macvlan', name: 'm', values: {}, perMember: [{ target: 'n1', values: { parent: 'a' } }, { target: 'n2', values: { parent: 'b' } }] });
  assert.equal(res.status >= 400, true);
  assert.ok(calls.some((c) => c[0] === 'delete' && c[1] === 'm'));
});

test('edit merges existing config and never sends type', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/networks/br`).send({ type: 'bridge', description: 'new', values: { 'ipv4.nat': false } });
  assert.equal(res.status, 200);
  const upd = calls.find((c) => c[0] === 'update');
  assert.equal(upd[2].config['ipv4.address'], '10.0.0.1/24');
  assert.equal(upd[2].config['ipv4.nat'], 'false');
  assert.ok(!('type' in upd[2]));
});
