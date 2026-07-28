import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: true, server_name: 'node-a' }),
    listClusterMembers: async () => [
      { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64' },
      { server_name: 'node-b', url: 'https://b:8443', status: 'Offline', roles: [], architecture: 'x86_64' },
    ],
    getClusterMemberState: async (n) => { if (n === 'node-b') throw new Error('offline'); return { sysinfo: { cpu_threads: 8, total_ram: 16000, free_ram: 8000 } }; },
    updateClusterMemberState: async (n, a) => { calls.push(['state', n, a]); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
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
