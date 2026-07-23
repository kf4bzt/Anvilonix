import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const client = {
    listSnapshots: async () => [{ name: 'snap0', created_at: '2026-07-23T20:00:00Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' }],
    getInstance: async () => ({ config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w' } }),
    createSnapshot: async (n, s, st) => { calls.push(['create', n, s, st]); return { status: 'Success' }; },
    deleteSnapshot: async (n, s) => { calls.push(['delete', n, s]); return { status: 'Success' }; },
    restoreSnapshot: async (n, s) => { calls.push(['restore', n, s]); return { status: 'Success' }; },
    patchInstance: async (n, p) => { calls.push(['patch', n, p]); return {}; },
  };
  const f = async () => client; f.calls = calls; return f;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('GET snapshots returns normalized list + schedule (any authed)', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${serverId}/instances/web/snapshots`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.snapshots[0], { name: 'snap0', createdAt: '2026-07-23T20:00:00Z', stateful: false, expiresAt: null });
  assert.deepEqual(res.body.schedule, { schedule: '@daily', expiry: '4w', pattern: '' });
});

test('operator can create/delete/restore/schedule; viewer 403; invalid name 400; unknown server 404', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }]);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'bad name' })).status, 400);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'snap1' })).status, 201);
  assert.deepEqual(factory.calls.at(-1), ['create', 'web', 'snap1', false]);
  assert.equal((await op.delete(`/api/servers/${serverId}/instances/web/snapshots/snap1`)).status, 200);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots/snap1/restore`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['restore', 'web', 'snap1']);
  assert.equal((await op.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({ schedule: '@daily', expiry: '4w', pattern: 'auto-%d' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['patch', 'web', { config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' } }]);

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'x' })).status, 403);
  assert.equal((await val.delete(`/api/servers/${serverId}/instances/web/snapshots/snap0`)).status, 403);
  assert.equal((await val.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({})).status, 403);

  assert.equal((await op.get(`/api/servers/nope/instances/web/snapshots`)).status, 404);
});
