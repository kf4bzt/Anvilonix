import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const client = {
    serverInfo: async () => ({ environment: { architectures: ['x86_64', 'i686'] } }),
    listImages: async () => [{ aliases: [{ name: 'debian/12' }], properties: { os: 'Debian', release: 'bookworm' }, architecture: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789' }],
  };
  return async () => client;
}

async function seeded() {
  // fake fetcher asserts it receives the mapped arch and returns a canned list
  const fetchRemoteImages = async ({ imageServer, arch }) => {
    assert.equal(arch, 'amd64');
    return [{ alias: 'debian/12', os: 'Debian', release: 'bookworm', variant: 'default', container: true, vm: true }];
  };
  const { app } = await makeApp({ clientFactory: fakeFactory(), fetchRemoteImages });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id };
}

test('remote images: arch-mapped, returns parsed list', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/images/remote`);
  assert.equal(res.status, 200);
  assert.equal(res.body[0].alias, 'debian/12');
  assert.equal(res.body[0].vm, true);
});

test('local images: normalized', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/images/local`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body[0], { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: '', size: 0, cached: false, lastUsedAt: '', uploadedAt: '' });
});

test('unknown server → 404', async () => {
  const { app } = await seeded();
  const ad = await loggedInAgent(app);
  assert.equal((await ad.get('/api/servers/nope/images/remote')).status, 404);
  assert.equal((await ad.get('/api/servers/nope/images/local')).status, 404);
});
