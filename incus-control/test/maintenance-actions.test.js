import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createMaintenanceActions } from '../lib/maintenanceActions.js';
import { makeApp, loggedInAgent } from './_agent.js';

function environment() {
  const state = { location: 'one', status: 'Running', members: ['one', 'two'], devices: {}, calls: [], archive: 0 };
  const server = { id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' };
  const client = {
    serverInfo: async () => ({}), getCluster: async () => ({ enabled: true }),
    listInstances: async () => [{ name: 'web', location: state.location, status: state.status, type: 'virtual-machine', expanded_devices: state.devices }],
    listNetworks: async () => [], listStoragePools: async () => [], listClusterMembers: async () => state.members.map(server_name => ({ server_name, status: 'Online' })),
    instanceAction: async (...args) => { state.calls.push(args); return {}; }, updateClusterMemberState: async (...args) => { state.calls.push(args); return {}; },
  };
  const options = { getServerStore: () => ({ get: async id => id === server.id ? server : null }), clientFactory: () => client, getLoadBalancerStore: () => ({ list: () => [] }), declarations: { list: async () => [] } };
  return { state, server, client, options };
}
const principal = { username: 'alice', role: 'admin', serverId: 'lab', nodeId: 'inst:web', action: 'stop' };

test('review is read-only, bound to principal, target, environment and action, and single-use', async () => {
  const env = environment(), guard = createMaintenanceActions(env.options);
  const result = await guard.issue(principal); assert.equal(env.state.calls.length, 0);
  for (const patch of [{ username: 'bob' }, { serverId: 'other' }, { nodeId: 'inst:other' }, { action: 'restart' }]) await assert.rejects(guard.validate({ ...principal, ...patch, token: result.reviewToken }), { statusCode: 409 });
  assert.equal(await guard.validate({ ...principal, token: result.reviewToken }), env.server);
  await assert.rejects(guard.validate({ ...principal, token: result.reviewToken }), { statusCode: 409 });
});

test('changes in placement, state, devices, membership and physical endpoint invalidate reviews', async () => {
  for (const mutate of [env => { env.state.location = 'two'; }, env => { env.state.status = 'Stopped'; }, env => { env.state.devices = { nic: { type: 'nic', network: 'new-net' } }; }, env => { env.state.members = ['one']; }, env => { env.server.fingerprint = 'changed'; }]) {
    const env = environment(), guard = createMaintenanceActions(env.options), result = await guard.issue(principal);
    mutate(env); await assert.rejects(guard.validate({ ...principal, token: result.reviewToken }), { statusCode: 409 }); assert.equal(env.state.calls.length, 0);
  }
});

test('elapsed reviews and unsupported/unauthorized actions cannot be used', async () => {
  const env = environment(), guard = createMaintenanceActions({ ...env.options, ttlMs: 5 });
  const result = await guard.issue(principal); await setTimeout(15);
  await assert.rejects(guard.validate({ ...principal, token: result.reviewToken }), { statusCode: 409 });
  for (const patch of [{ action: 'delete' }, { action: 'start' }, { nodeId: 'pool:shared' }]) await assert.rejects(guard.issue({ ...principal, ...patch }), { statusCode: 400 });
  await assert.rejects(guard.issue({ ...principal, role: 'viewer' }), { statusCode: 403 });
  await assert.rejects(guard.issue({ ...principal, nodeId: 'host:one', action: 'evacuate', role: 'operator' }), { statusCode: 403 });
});

test('fresh timestamps do not invalidate reviews, forced shutdown and missing inventory are rejected', async () => {
  const env = environment(), guard = createMaintenanceActions(env.options);
  let result = await guard.issue(principal); await setTimeout(5);
  await guard.validate({ ...principal, token: result.reviewToken });
  result = await guard.issue(principal);
  await assert.rejects(guard.validate({ ...principal, token: result.reviewToken, force: true }), { statusCode: 400 });
  env.client.listInstances = async () => { throw new Error('PRIVATE'); };
  await assert.rejects(guard.issue(principal), error => error.statusCode === 503 && !error.message.includes('PRIVATE'));
});

test('last-member evacuation requires explicit name confirmation even with a valid review', async () => {
  const env = environment(); env.state.members = ['one']; const guard = createMaintenanceActions(env.options);
  const target = { ...principal, nodeId: 'host:one', action: 'evacuate' };
  let result = await guard.issue(target); assert.equal(result.lastMember, true);
  await assert.rejects(guard.validate({ ...target, token: result.reviewToken }), { statusCode: 409 });
  result = await guard.issue(target); await guard.validate({ ...target, token: result.reviewToken, confirmMember: 'one' });
});

test('existing action endpoints enforce reviewed tokens, permissions, fresh conditions and replay protection', async () => {
  const env = environment();
  const { app } = await makeApp({ clientFactory: () => env.client, users: [{ username: 'operator', role: 'operator' }, { username: 'viewer', role: 'viewer' }], fetchAnvilonixStatus: async () => null });
  app.locals.loadBalancerStore = { list: () => [] };
  const admin = await loggedInAgent(app), operator = await loggedInAgent(app, 'pw', 'operator'), viewer = await loggedInAgent(app, 'pw', 'viewer');
  const server = (await admin.post('/api/servers').send(env.server)).body;
  const path = `/api/servers/${server.id}`, query = { nodeId: 'inst:web', action: 'stop' };
  const issue = agent => agent.get(`${path}/topology/maintenance-action-review`).query(query);
  assert.equal((await issue(viewer)).status, 403);
  let reviewed = await issue(operator); assert.equal(reviewed.status, 200); assert.equal(reviewed.headers['cache-control'], 'no-store');
  let payload = { action: 'stop', maintenanceReviewToken: reviewed.body.reviewToken };
  assert.equal((await admin.post(`${path}/instances/web/action`).send(payload)).status, 409);
  assert.equal((await operator.post(`${path}/instances/web/action`).send(payload)).status, 200); assert.equal(env.state.calls.length, 1);
  assert.equal((await operator.post(`${path}/instances/web/action`).send(payload)).status, 409);
  reviewed = await issue(operator); payload.maintenanceReviewToken = reviewed.body.reviewToken; env.state.location = 'two';
  assert.equal((await operator.post(`${path}/instances/web/action`).send(payload)).status, 409); assert.equal(env.state.calls.length, 1);
  assert.equal((await operator.get(`${path}/topology/maintenance-action-review`).query({ nodeId: 'host:one', action: 'evacuate' })).status, 403);
  env.state.members = ['one']; env.state.location = 'one';
  reviewed = await admin.get(`${path}/topology/maintenance-action-review`).query({ nodeId: 'host:one', action: 'evacuate' });
  assert.equal(reviewed.status, 200); assert.equal(reviewed.body.lastMember, true);
  assert.equal((await admin.post(`${path}/cluster/members/one/evacuate`).send({ maintenanceReviewToken: reviewed.body.reviewToken })).status, 409);
  reviewed = await admin.get(`${path}/topology/maintenance-action-review`).query({ nodeId: 'host:one', action: 'evacuate' });
  assert.equal((await admin.post(`${path}/cluster/members/one/evacuate`).send({ maintenanceReviewToken: reviewed.body.reviewToken, confirmMember: 'one' })).status, 200);
  assert.equal(env.state.calls.length, 2);
});
