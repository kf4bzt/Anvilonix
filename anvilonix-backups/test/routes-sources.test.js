import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-src-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    anvilonixSecret: 'test-anvilonix-secret',
    ...extra,
  });
  return app;
}

test('admin can register a source; credentials never echo back', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://192.168.1.190:8443', fingerprint: 'AA:BB', clientCert: '-----BEGIN...', clientKey: '-----BEGIN...' });
  assert.equal(res.status, 200);
  assert.equal(res.body.source.clientCert, undefined);
  assert.equal(res.body.source.credEnc, undefined);
  assert.equal(res.body.source.name, 'lab-01');

  const listed = await agent.get('/api/sources');
  assert.equal(listed.body.sources.length, 1);
  assert.equal(listed.body.sources[0].clientCert, undefined);
});

test('a non-admin cannot register a source', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-src-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), anvilonixSecret: 'x', users: [{ username: 'val', role: 'viewer' }] });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' });
  assert.equal(res.status, 403);
});

test('registering a source is rejected when ANVILONIX_SECRET is not set', async (t) => {
  const app = await withApp(t, { anvilonixSecret: '' });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' });
  assert.equal(res.status, 501);
});

test('rejects an unsupported source type and missing fields', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/sources').send({ name: 'x', type: 'lxd', apiUrl: 'https://x', fingerprint: 'A', clientCert: 'c', clientKey: 'k' })).status, 400);
  assert.equal((await agent.post('/api/sources').send({ name: 'x', type: 'incus' })).status, 400);
  assert.equal((await agent.post('/api/sources').send({ name: 'x', type: 'docker' })).status, 400);
});

test('admin can register a docker source with its own field shape', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: '-----BEGIN CERTIFICATE-----...', clientCert: 'c', clientKey: 'k' });
  assert.equal(res.status, 200);
  assert.equal(res.body.source.type, 'docker');
  assert.equal(res.body.source.clientCert, undefined);
});

test('admin can delete a source', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const created = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  assert.equal((await agent.delete(`/api/sources/${created.id}`)).status, 200);
  assert.equal((await agent.get('/api/sources')).body.sources.length, 0);
});
