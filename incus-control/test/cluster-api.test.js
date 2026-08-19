import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory(opts = {}) {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: true, server_name: 'node-a' }),
    listClusterMembers: async () => [
      { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64' },
      { server_name: 'node-b', url: 'https://b:8443', status: 'Offline', roles: [], architecture: 'x86_64' },
    ],
    getClusterMemberState: async (n) => { if (n === 'node-b') throw new Error('offline'); return { sysinfo: { total_ram: 16000, free_ram: 8000 } }; },
    // cpuThreads comes from resources.cpu.total (cluster-member-state sysinfo has no CPU
    // field at all) — same per-member resources call cpuVendor/cpuModel already use below.
    getResources: opts.getResources || (async (target) => { if (target === 'node-a') return { cpu: { total: 8, sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 5 3600' }] } }; return { cpu: { sockets: [] } }; }),
    listStoragePools: opts.listStoragePools || (async () => [{ name: 'default' }]),
    storagePoolResources: opts.storagePoolResources || (async (pool, target) => { if (target === 'node-a') return { space: { used: 3000, total: 10000 } }; return { space: {} }; }),
    updateClusterMemberState: async (n, a) => { calls.push(['state', n, a]); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app, dir } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id, dir };
}

test('GET cluster lists members, isolates an offline member, any-authed', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  assert.equal(res.body.enabled, true);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.cpuThreads, 8);
  assert.equal(b.status, 'Offline');
  assert.equal(b.cpuThreads, 0); // state fetch failed -> isolated, zeros
});

test('GET cluster includes each member\'s real CPU vendor/model from a per-member resources call, so a placement picker can show it', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.cpuVendor, 'AuthenticAMD');
  assert.equal(a.cpuModel, 'AMD Ryzen 5 3600');
  // node-b's resources call returns no sockets in this fixture — must report empty, not throw.
  assert.equal(b.cpuVendor, '');
  assert.equal(b.cpuModel, '');
});

test('GET cluster includes each member\'s storage usage, summed across all pools for that member', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.storageUsed, 3000);
  assert.equal(a.storageTotal, 10000);
  // node-b's fixture returns an empty space object -> zeros, not a throw.
  assert.equal(b.storageUsed, 0);
  assert.equal(b.storageTotal, 0);
});

test('GET cluster tolerates a storagePoolResources failure per member without failing the whole request', async () => {
  const factory = fakeFactory({ storagePoolResources: async () => { throw new Error('not supported'); } });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${srv.body.id}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  assert.equal(a.storageUsed, 0);
  assert.equal(a.storageTotal, 0);
});

test('GET cluster tolerates a getResources failure per member (older Incus, unreachable member) without failing the whole request', async () => {
  const factory = fakeFactory({ getResources: async () => { throw new Error('not supported'); } });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${srv.body.id}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  assert.equal(a.cpuVendor, '');
  assert.equal(a.cpuModel, '');
});

test('GET cluster includes each member\'s cached Incus version from the updates snapshot', async () => {
  const { createUpdatesStore } = await import('../lib/updatesStore.js');
  const { app, dir, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const updatesStore = createUpdatesStore(`${dir}/updates.json`);
  await updatesStore.saveDaemonScan({ [serverId]: { version: '7.0.1', outdated: true, mismatched: false, members: { 'node-a': '7.0.1', 'node-b': '7.3.0' } } });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.incusVersion, '7.0.1');
  assert.equal(b.incusVersion, '7.3.0');
});

test('GET cluster tolerates no cached version data at all (scanner has not run yet)', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  assert.equal(a.incusVersion, '');
});

test('evacuate/restore are admin-only and call through', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/members/node-a/evacuate`)).status, 403);
  const admin = await loggedInAgent(app);
  assert.equal((await admin.post(`/api/servers/${serverId}/cluster/members/node-a/evacuate`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['state', 'node-a', 'evacuate']);
  assert.equal((await admin.post(`/api/servers/${serverId}/cluster/members/node-a/restore`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['state', 'node-a', 'restore']);
});

test('non-cluster server reports enabled:false', async () => {
  const factory = async () => ({ getCluster: async () => ({ enabled: false }) });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 's', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await admin.get(`/api/servers/${srv.body.id}/cluster`);
  assert.equal(res.status, 200);
  assert.equal(res.body.enabled, false);
});

function fbFactory() {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: false }),
    setServerConfig: async (config) => { calls.push(['config', config]); return {}; },
    enableCluster: async (n) => { calls.push(['enable', n]); return { status: 'Success' }; },
    // Real Incus shape: the token components come back in the operation's `metadata`.
    createClusterMember: async (n) => { calls.push(['token', n]); return { status_code: 200, metadata: { server_name: n, fingerprint: 'fp', addresses: ['1.2.3.4:8443'], secret: 's', expires_at: 'T' } }; },
    deleteClusterMember: async (n, force) => { calls.push(['remove', n, force]); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}

async function seededFB(users) {
  const factory = fbFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('enable clustering sets https_address + enables (admin only)', async () => {
  const { app, factory, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/enable`).send({ serverName: 'node-a' })).status, 403);
  const admin = await loggedInAgent(app);
  const res = await admin.post(`/api/servers/${serverId}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: '10.0.0.1:8443' });
  assert.equal(res.status, 200);
  assert.deepEqual(factory.calls, [['config', { 'cluster.https_address': '10.0.0.1:8443' }], ['enable', 'node-a']]);
});

test('mint join token returns the token (admin only)', async () => {
  const { app, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const admin = await loggedInAgent(app);
  const res = await admin.post(`/api/servers/${serverId}/cluster/members`).send({ serverName: 'node-b' });
  assert.equal(res.status, 200);
  assert.equal(res.body.member, 'node-b');
  // The pasteable token is the metadata struct, base64-encoded (as `incus cluster add` prints).
  assert.deepEqual(JSON.parse(Buffer.from(res.body.token, 'base64').toString('utf8')).server_name, 'node-b');
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/members`).send({ serverName: 'node-c' })).status, 403);
});

test('remove member calls deleteClusterMember with force flag (admin only)', async () => {
  const { app, factory, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const admin = await loggedInAgent(app);
  assert.equal((await admin.delete(`/api/servers/${serverId}/cluster/members/node-b`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['remove', 'node-b', false]);
  assert.equal((await admin.delete(`/api/servers/${serverId}/cluster/members/node-b?force=1`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['remove', 'node-b', true]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.delete(`/api/servers/${serverId}/cluster/members/node-b`)).status, 403);
});

test('enable refuses (409) and touches nothing when clustering is already enabled', async () => {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: true }),
    setServerConfig: async (c) => { calls.push(['config', c]); return {}; },
    enableCluster: async (n) => { calls.push(['enable', n]); return {}; },
  };
  const { app } = await makeApp({ clientFactory: async () => client });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  const res = await admin.post(`/api/servers/${srv.body.id}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: '10.0.0.1:8443' });
  assert.equal(res.status, 409);
  assert.deepEqual(calls, []); // never set config or enabled on an already-clustered node
});
