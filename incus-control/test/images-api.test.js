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
  const fetchRemoteImages = async ({ imageServer: _imageServer, arch }) => {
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

import { makeApp as makeApp2, loggedInAgent as login2 } from './_agent.js';

function pruneFactory() {
  const calls = [];
  const client = {
    serverInfo: async () => ({ environment: { architectures: ['x86_64'] } }),
    listImages: async () => [
      { fingerprint: 'aaaa1111', cached: true, size: 100 },
      { fingerprint: 'bbbb2222', cached: false, size: 200 },
      { fingerprint: 'cccc3333', cached: true, size: 300 },
    ],
    deleteImage: async (fp) => { calls.push(fp); if (fp === 'cccc3333') throw Object.assign(new Error('image in use'), { statusCode: 400, expose: true }); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; factory.client = client; return factory;
}

async function seededPrune(users) {
  const factory = pruneFactory();
  const { app } = await makeApp2({ users, clientFactory: factory });
  const admin = await login2(app);
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('admin can delete a local image; bad fingerprint 400; unknown server 404; non-admin 403', async () => {
  const { app, factory, serverId } = await seededPrune([{ username: 'op', role: 'operator' }]);
  const admin = await login2(app);
  assert.equal((await admin.delete(`/api/servers/${serverId}/images/aaaa1111`)).status, 200);
  assert.ok(factory.calls.includes('aaaa1111'));
  assert.equal((await admin.delete(`/api/servers/${serverId}/images/not-hex!`)).status, 400);
  assert.equal((await admin.delete(`/api/servers/nope/images/aaaa1111`)).status, 404);
  const op = await login2(app, 'pw', 'op');
  assert.equal((await op.delete(`/api/servers/${serverId}/images/aaaa1111`)).status, 403);
});

test('admin prune reports removed/freed/skipped; non-admin 403', async () => {
  const { app, serverId } = await seededPrune([{ username: 'op', role: 'operator' }]);
  const admin = await login2(app);
  const res = await admin.post(`/api/servers/${serverId}/images/prune`).send({});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { removed: 1, freed: 100, skipped: 1 });
  const op = await login2(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/images/prune`).send({})).status, 403);
});

test('successful image mutations invalidate the dashboard while failed mutations do not', async () => {
  const { app, factory, serverId } = await seededPrune();
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const admin = await login2(app);

  assert.equal((await admin.delete(`/api/servers/${serverId}/images/aaaa1111`)).status, 200);
  assert.deepEqual(invalidations, [serverId]);

  assert.equal((await admin.delete(`/api/servers/${serverId}/images/cccc3333`)).status, 400);
  assert.deepEqual(invalidations, [serverId]);

  assert.equal((await admin.post(`/api/servers/${serverId}/images/prune`).send({})).status, 200);
  assert.deepEqual(invalidations, [serverId, serverId]);

  factory.client.listImages = async () => { throw new Error('image inventory unavailable'); };
  assert.equal((await admin.post(`/api/servers/${serverId}/images/prune`).send({})).status, 500);
  assert.deepEqual(invalidations, [serverId, serverId]);
});
