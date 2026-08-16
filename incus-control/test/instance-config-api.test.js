import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

// Fake client: getInstance returns a VM with existing config; putInstance records the body.
function fakeFactory() {
  const calls = [];
  const client = {
    listInstances: async () => [],
    getInstance: async (n) => ({
      name: n, type: 'virtual-machine', status: 'Running',
      architecture: 'x86_64', ephemeral: false, profiles: ['default'],
      description: 'old', devices: { root: { type: 'disk' } },
      config: { 'limits.cpu': '1', 'volatile.uuid': 'abc', 'boot.autostart': 'false' },
    }),
    putInstance: async (n, body) => { calls.push(['put', n, body]); return { status: 'Success' }; },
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

test('operator can edit config; merged config is PUT and restartRequired reported', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put(`/api/servers/${serverId}/instances/web/config`)
    .send({ description: 'new', cpu: '4', memory: '2GiB', config: { 'boot.autostart': 'true' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.restartRequired, true); // running VM, limits changed
  const [, name, body] = factory.calls.at(-1);
  assert.equal(name, 'web');
  assert.equal(body.config['limits.cpu'], '4');
  assert.equal(body.config['limits.memory'], '2GiB');
  assert.equal(body.config['boot.autostart'], 'true');
  assert.equal(body.config['volatile.uuid'], 'abc'); // preserved
  assert.equal(body.description, 'new');
  assert.deepEqual(body.profiles, ['default']); // untouched
});

test('cloud-init fields are set on an existing instance\'s config, but never trigger restartRequired — cloud-init only runs on first boot, a restart cannot re-apply it', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put(`/api/servers/${serverId}/instances/web/config`)
    .send({ cpu: '1', cloudInitUserData: '#cloud-config\npackages:\n  - htop' });
  assert.equal(res.status, 200);
  assert.equal(res.body.restartRequired, false); // only the cloud-init key changed, not limits.*
  const [, , body] = factory.calls.at(-1);
  assert.equal(body.config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
});

test('invalid memory is rejected with 400 and never calls Incus', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put(`/api/servers/${serverId}/instances/web/config`).send({ memory: 'lots' });
  assert.equal(res.status, 400);
  assert.equal(factory.calls.length, 0);
});

test('unknown server 404s', async () => {
  const { app } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put('/api/servers/nope/instances/web/config').send({ cpu: '2' });
  assert.equal(res.status, 404);
});

test('viewer is forbidden', async () => {
  const { app, serverId } = await seededApp([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.put(`/api/servers/${serverId}/instances/web/config`).send({ cpu: '2' });
  assert.equal(res.status, 403);
});
