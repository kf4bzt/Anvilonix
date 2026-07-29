import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function app(tested = []) {
  return makeApp({
    users: [{ username: 'op', role: 'operator' }],
    backupSecret: 'test-secret',
    makeUploader: () => ({ test: async () => { tested.push(true); } }),
  });
}

test('admin CRUD works and secrets are never returned', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  const created = await admin.post('/api/backup-targets').send({ name: 'minio', type: 's3', config: { endpoint: 'h', bucket: 'b' }, secret: { accessKey: 'AK', secretKey: 'SK' } });
  assert.equal(created.status, 200);
  assert.ok(created.body.target.id);
  assert.equal(created.body.target.secretEnc, undefined);
  const list = await admin.get('/api/backup-targets');
  assert.equal(list.body.targets.length, 1);
  assert.equal(JSON.stringify(list.body).includes('AK'), false); // secret never leaves
  assert.equal(JSON.stringify(list.body).includes('SK'), false);
});

test('test-connection uses the uploader; non-admin is 403', async () => {
  const tested = [];
  const { app: a } = await app(tested);
  const admin = await loggedInAgent(a);
  const t = await admin.post('/api/backup-targets').send({ name: 'm', type: 's3', config: {}, secret: { accessKey: 'a', secretKey: 'b' } });
  const res = await admin.post(`/api/backup-targets/${t.body.target.id}/test`);
  assert.equal(res.status, 200);
  assert.equal(tested.length, 1);
  const op = await loggedInAgent(a, 'pw', 'op');
  assert.equal((await op.get('/api/backup-targets')).status, 403);
});

test('without BACKUP_SECRET, creating a target is 501', async () => {
  const { app: a } = await makeApp({ backupSecret: '' });
  const admin = await loggedInAgent(a);
  const res = await admin.post('/api/backup-targets').send({ name: 'x', type: 's3', config: {}, secret: { a: 1 } });
  assert.equal(res.status, 501);
});
