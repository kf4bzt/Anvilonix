import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}), ...extra });
  return app;
}

test('admin can add/list/update/delete a target; secret never echoes back', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const added = await agent.post('/api/backup-targets').send({ name: 's3-offsite', type: 's3', config: { bucket: 'x', endpoint: 's3.example.com' }, secret: { accessKey: 'AKIA', secretKey: 'shh' } });
  assert.equal(added.status, 200);
  assert.equal(added.body.target.secretEnc, undefined);
  assert.equal(added.body.target.secret, undefined);

  const listed = await agent.get('/api/backup-targets');
  assert.equal(listed.body.targets.length, 1);

  const updated = await agent.put(`/api/backup-targets/${added.body.target.id}`).send({ name: 'renamed' });
  assert.equal(updated.body.target.name, 'renamed');

  assert.equal((await agent.delete(`/api/backup-targets/${added.body.target.id}`)).status, 200);
  assert.equal((await agent.get('/api/backup-targets')).body.targets.length, 0);
});

test('a non-admin cannot manage targets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}), users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: {} })).status, 403);
});

test('adding a target is rejected when ANVILONIX_SECRET is not set', async (t) => {
  const app = await withApp(t, { anvilonixSecret: '' });
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: {} })).status, 501);
});

test('rejects an invalid target type', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/backup-targets').send({ name: 'x', type: 'ftp', config: {}, secret: {} })).status, 400);
});

test('updating a target without touching the secret leaves it unchanged', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const added = (await agent.post('/api/backup-targets').send({ name: 'x', type: 's3', config: { bucket: 'a' }, secret: { accessKey: 'k' } })).body.target;
  const updated = await agent.put(`/api/backup-targets/${added.id}`).send({ config: { bucket: 'b' } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.target.config.bucket, 'b');
});

test('updating an unknown target 404s', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  assert.equal((await agent.put('/api/backup-targets/nope').send({ name: 'x' })).status, 404);
});

test('POST .../test calls the uploader\'s test() with the decrypted secret', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-target-route3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seen = [];
  const { app } = await makeApp({
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}),
    makeUploader: (target, secret) => { seen.push({ target, secret }); return { test: async () => {} }; },
  });
  const agent = await loggedInAgent(app);
  const added = await agent.post('/api/backup-targets').send({ name: 's3-offsite', type: 's3', config: { bucket: 'x' }, secret: { accessKey: 'AKIA', secretKey: 'shh' } });
  const res = await agent.post(`/api/backup-targets/${added.body.target.id}/test`);
  assert.equal(res.status, 200);
  assert.equal(seen[0].secret.accessKey, 'AKIA');
});

test('POST .../test on an unknown target 404s', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  assert.equal((await agent.post('/api/backup-targets/nope/test')).status, 404);
});
