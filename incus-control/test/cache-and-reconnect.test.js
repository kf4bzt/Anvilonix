import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

test('static SPA assets are served no-cache so new deploys are not stale', async () => {
  const { app } = await makeApp();
  const html = await request(app).get('/');
  assert.match(html.headers['cache-control'] || '', /no-cache/);
  const js = await request(app).get('/app.js');
  assert.match(js.headers['cache-control'] || '', /no-cache/);
});

function enableFactory() {
  const client = {
    getCluster: async () => ({ enabled: false }),
    setServerConfig: async () => ({}),
    enableCluster: async () => ({ status: 'Success' }),
  };
  return async () => client;
}

test('enabling clustering updates this environment (apiUrl + discovered fingerprint) in place', async () => {
  const { app, serversPath } = await makeApp({
    clientFactory: enableFactory(),
    discoverFingerprint: async (apiUrl) => `fp-for-${apiUrl}`,
  });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://old:8443', fingerprint: 'OLD' });
  const res = await admin.post(`/api/servers/${srv.body.id}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: 'new:8443' });
  assert.equal(res.status, 200);
  assert.equal(res.body.updated.apiUrl, 'https://new:8443');
  assert.equal(res.body.updated.fingerprint, 'fp-for-https://new:8443');
  const { readFile } = await import('node:fs/promises');
  const stored = JSON.parse(await readFile(serversPath, 'utf8'))[0];
  assert.equal(stored.apiUrl, 'https://new:8443');
  assert.equal(stored.fingerprint, 'fp-for-https://new:8443');
});

test('enable reports fingerprintError but still enables when discovery fails', async () => {
  const { app } = await makeApp({
    clientFactory: enableFactory(),
    discoverFingerprint: async () => { throw new Error('unreachable'); },
  });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://old:8443', fingerprint: 'OLD' });
  const res = await admin.post(`/api/servers/${srv.body.id}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: 'new:8443' });
  assert.equal(res.status, 200);
  assert.equal(res.body.fingerprintError, 'unreachable');
  assert.equal(res.body.updated.apiUrl, 'https://new:8443'); // apiUrl still updated
});

test('refresh-fingerprint re-discovers and updates (admin only)', async () => {
  const { app, serversPath } = await makeApp({
    users: [{ username: 'op', role: 'operator' }],
    clientFactory: async () => ({}),
    discoverFingerprint: async () => 'REFRESHED',
  });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'OLD' });
  const res = await admin.post(`/api/servers/${srv.body.id}/refresh-fingerprint`);
  assert.equal(res.status, 200);
  assert.equal(res.body.fingerprint, 'REFRESHED');
  const { readFile } = await import('node:fs/promises');
  assert.equal(JSON.parse(await readFile(serversPath, 'utf8'))[0].fingerprint, 'REFRESHED');
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${srv.body.id}/refresh-fingerprint`)).status, 403);
});

test('enable rejects a cluster address that is not host:port (400, no bricking)', async () => {
  const { app } = await makeApp({ clientFactory: enableFactory(), discoverFingerprint: async () => 'fp' });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://old:8443', fingerprint: 'OLD' });
  const res = await admin.post(`/api/servers/${srv.body.id}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: 'https://x:8443' });
  assert.equal(res.status, 400); // a full URL in the host:port field is rejected
});
