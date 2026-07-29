import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent } from './_agent.js';

function backupClient(calls = []) {
  const client = {
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-01-02T03:04:05Z', expires_at: '0001-01-01T00:00:00Z' }],
    createBackup: async (name, spec) => { calls.push(['create', name, spec]); return {}; },
    deleteBackup: async (name, backup) => { calls.push(['delete', name, backup]); return {}; },
  };
  return async () => client;
}

async function appWith(calls) {
  return makeApp({
    users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }],
    clientFactory: backupClient(calls),
    openBackupStream: async () => Readable.from(Buffer.from('TARBYTES')),
  });
}

test('list backups is available to any authed user and normalizes', async () => {
  const { app } = await appWith([]);
  const agent = await loggedInAgent(app, 'pw', 'view');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const res = await agent.get(`/api/servers/${srv.body.id}/instances/web/backups`);
  assert.equal(res.status, 200);
  assert.equal(res.body.backups[0].name, 'backup-1');
  assert.equal(res.body.backups[0].expiresAt, ''); // zero-time dropped
});

test('create/delete/export require operator; viewer is 403', async () => {
  const { app } = await appWith([]);
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const viewer = await loggedInAgent(app, 'pw', 'view');
  assert.equal((await viewer.post(`/api/servers/${srv.body.id}/instances/web/backups`)).status, 403);
  assert.equal((await viewer.delete(`/api/servers/${srv.body.id}/instances/web/backups/backup-1`)).status, 403);
  assert.equal((await viewer.get(`/api/servers/${srv.body.id}/instances/web/backups/backup-1/export`)).status, 403);
});

test('create issues a timestamped backup name; export streams with a filename', async () => {
  const calls = [];
  const { app } = await appWith(calls);
  const op = await loggedInAgent(app, 'pw', 'op');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  const created = await op.post(`/api/servers/${srv.body.id}/instances/web/backups`).send({});
  assert.equal(created.status, 200);
  assert.match(created.body.name, /^backup-\d{8}-\d{6}$/);
  assert.equal(calls.find((c) => c[0] === 'create')[2].optimized_storage, true);

  const exp = await op.get(`/api/servers/${srv.body.id}/instances/web/backups/backup-1/export`)
    .buffer(true)
    .parse((res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
  assert.equal(exp.status, 200);
  assert.match(exp.headers['content-disposition'], /attachment; filename="web-backup-1\.tar\.gz"/);
  assert.equal(exp.body.toString(), 'TARBYTES');
});

test('export rejects an invalid backup name (400)', async () => {
  const { app } = await appWith([]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const srv = await (await loggedInAgent(app)).post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' });
  assert.equal((await op.get(`/api/servers/${srv.body.id}/instances/web/backups/..%2Fetc/export`)).status, 400);
});
