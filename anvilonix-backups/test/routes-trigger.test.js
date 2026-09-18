import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-trigger-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'test-anvilonix-secret',
    anvilonixTriggerToken: 'test-trigger-token',
    incusClientFactory: () => ({ createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }), deleteBackup: async () => ({}) }),
    openBackupStream: async () => Readable.from(['fake tarball bytes']),
    ...extra,
  });
  return app;
}

async function post(app, path, token) {
  const supertest = (await import('supertest')).default;
  const req = supertest(app).post(path);
  return token === undefined ? req.send() : req.set('Authorization', `Bearer ${token}`).send();
}

test('POST /api/trigger/.../backup is 501 when ANVILONIX_TRIGGER_TOKEN is not set', async (t) => {
  const app = await withApp(t, { anvilonixTriggerToken: '' });
  const res = await post(app, '/api/trigger/sources/x/instances/y/backup', 'whatever');
  assert.equal(res.status, 501);
});

test('POST /api/trigger/.../backup is 401 with no bearer token or the wrong one', async (t) => {
  const app = await withApp(t);
  assert.equal((await post(app, '/api/trigger/sources/x/instances/y/backup')).status, 401);
  assert.equal((await post(app, '/api/trigger/sources/x/instances/y/backup', 'wrong')).status, 401);
});

test('POST /api/trigger/.../backup is 404 for an unknown source, without needing a session', async (t) => {
  const app = await withApp(t);
  const res = await post(app, '/api/trigger/sources/does-not-exist/instances/y/backup', 'test-trigger-token');
  assert.equal(res.status, 404);
});

test('POST /api/trigger/.../backup performs a local backup and records a run, with no remote target configured', async (t) => {
  const app = await withApp(t);
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.ok(res.body.name);
  assert.ok(res.body.bytes > 0);
  assert.equal(res.body.remoteStatus, '');

  const runs = (await admin.get('/api/backup-runs')).body.runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].name, res.body.name);
});

test('POST /api/trigger/.../backup also copies off-site when the instance has a schedule with a target, without the caller needing to know the target id', async (t) => {
  const app = await withApp(t, {
    makeUploader: () => ({ upload: async (stream) => { for await (const _ of stream); } }),
  });
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const target = (await admin.post('/api/backup-targets').send({ name: 'S3', type: 's3', config: { endpoint: 'x', bucket: 'b' }, secret: { accessKey: 'a', secretKey: 's' } })).body.target;
  await admin.put(`/api/sources/${source.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0, targetId: target.id });

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  assert.equal(res.status, 200);
  assert.equal(res.body.remoteStatus, 'success');

  const runs = (await admin.get('/api/backup-runs')).body.runs;
  assert.equal(runs[0].remoteStatus, 'success');
});

test('POST /api/trigger/.../backup records a failed run (and returns 500) when the local backup itself fails', async (t) => {
  const app = await withApp(t, {
    incusClientFactory: () => ({ createBackup: async () => { throw new Error('incus unreachable'); }, deleteBackup: async () => ({}) }),
  });
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  assert.equal(res.status, 500);

  const runs = (await admin.get('/api/backup-runs')).body.runs;
  assert.equal(runs[0].status, 'failed');
  assert.match(runs[0].error, /incus unreachable/);
});
