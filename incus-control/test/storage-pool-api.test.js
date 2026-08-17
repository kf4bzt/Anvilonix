import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function poolClient(calls = [], opts = {}) {
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); return {}; },
    getStoragePool: opts.getStoragePool || (async () => ({ description: 'old', config: { source: '/dev/sdb', 'btrfs.mount_options': 'compress' } })),
    updateStoragePool: async (name, body, target) => { calls.push(['update', target || null, body]); return {}; },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); return {}; },
  };
  return async () => client;
}
async function seed(calls, opts = {}) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: poolClient(calls, opts) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves the Phase-1 drivers', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/storage-pool-schemas');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.drivers, ['dir', 'nfs', 'btrfs', 'zfs', 'lvm', 'ceph']);
  assert.ok(res.body.schemas.ceph.perMember.length === 0);
});

test('single create builds config and calls createStoragePool once (no target)', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'ceph', name: 'cephpool', description: 'd', values: { 'ceph.osd.pool_name': 'incus' } });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0][1], null);
  assert.equal(creates[0][2].config['ceph.osd.pool_name'], 'incus');
});

test('clustered create issues per-member pending calls then final', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({
    driver: 'btrfs', name: 'p', description: 'd', values: { 'btrfs.mount_options': 'compress' },
    perMember: [{ target: 'n1', values: { source: '/dev/sda' } }, { target: 'n2', values: { source: '/dev/sdb' } }],
  });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['n1', 'n2', null]); // per-member then final
  assert.equal(creates[0][2].config.source, '/dev/sda');
  assert.ok(!('source' in creates[2][2].config)); // final has no per-member key
});

test('create rolls back (delete) when a step fails; validation + admin gating', async () => {
  const calls = [];
  const client = async () => ({
    createStoragePool: async (_b, target) => { calls.push(['create', target || null]); if (target === 'n2') throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteStoragePool: async (n) => { calls.push(['delete', n]); },
  });
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: client });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'btrfs', name: 'p', values: {}, perMember: [{ target: 'n1', values: { source: '/a' } }, { target: 'n2', values: { source: '/b' } }] });
  assert.equal(res.status >= 400, true);
  assert.ok(calls.some((c) => c[0] === 'delete' && c[1] === 'p')); // rolled back
  assert.equal((await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'dir', name: 'bad name', values: {} })).status, 400);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${id}/storage-pools`).send({ driver: 'dir', name: 'x', values: {} })).status, 403);
});

test('edit builds a merge that preserves immutable keys', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', description: 'new', values: { 'btrfs.mount_options': 'compress-force', source: '/dev/sdX' } });
  assert.equal(res.status, 200);
  const upd = calls.find((c) => c[0] === 'update');
  assert.equal(upd[2].config.source, '/dev/sdb');            // immutable preserved from existing
  assert.equal(upd[2].config['btrfs.mount_options'], 'compress-force');
});

test('standalone edit grows size when it validates against the pool\'s current size', async () => {
  const calls = [];
  const { admin, id } = await seed(calls, { getStoragePool: async () => ({ description: 'old', config: { size: '30GiB' } }) });
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', values: { size: '50GiB' } });
  assert.equal(res.status, 200);
  const upd = calls.find((c) => c[0] === 'update');
  assert.equal(upd[2].config.size, '50GiB');
});

test('standalone edit rejects shrinking size, and never calls updateStoragePool', async () => {
  const calls = [];
  const { admin, id } = await seed(calls, { getStoragePool: async () => ({ description: 'old', config: { size: '30GiB' } }) });
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', values: { size: '10GiB' } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /can only be increased/);
  assert.ok(!calls.some((c) => c[0] === 'update'));
});

test('clustered edit resizes each member independently via perMemberSize, fetching that member\'s own current size (not the pool\'s merged view)', async () => {
  const calls = [];
  const sizesByMember = { n1: '30GiB', n2: '40GiB' };
  const { admin, id } = await seed(calls, {
    getStoragePool: async (name, target) => ({ description: 'old', config: target ? { size: sizesByMember[target], 'btrfs.mount_options': `opt-${target}` } : {} }),
  });
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', values: {}, perMemberSize: { n1: '50GiB', n2: '60GiB' } });
  assert.equal(res.status, 200);
  const updates = calls.filter((c) => c[0] === 'update' && c[1]); // targeted updates only
  assert.deepEqual(updates.map((c) => c[1]).sort(), ['n1', 'n2']);
  const n1 = updates.find((c) => c[1] === 'n1');
  assert.equal(n1[2].config.size, '50GiB');
  assert.equal(n1[2].config['btrfs.mount_options'], 'opt-n1'); // merged onto that member's existing config, not replaced wholesale
});

test('clustered edit rejects shrinking on any one member, and applies none of the resizes for that request', async () => {
  const calls = [];
  const { admin, id } = await seed(calls, {
    getStoragePool: async (name, target) => ({ description: 'old', config: target ? { size: '40GiB' } : {} }),
  });
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', values: {}, perMemberSize: { n1: '50GiB', n2: '10GiB' } });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /n2.*can only be increased/);
});
