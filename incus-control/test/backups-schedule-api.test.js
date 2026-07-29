import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function app() {
  return makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }] });
}
async function server(a) {
  const admin = await loggedInAgent(a);
  return (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
}

test('operator sets an enabled schedule; nextDueAt is computed; GET reads it back', async () => {
  const { app: a } = await app();
  const id = await server(a);
  const op = await loggedInAgent(a, 'pw', 'op');
  const put = await op.put(`/api/servers/${id}/instances/web/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0, keepLast: 5 });
  assert.equal(put.status, 200);
  assert.equal(put.body.schedule.enabled, true);
  assert.ok(put.body.schedule.nextDueAt > Date.now());
  const view = await loggedInAgent(a, 'pw', 'view');
  const got = await view.get(`/api/servers/${id}/instances/web/backup-schedule`);
  assert.equal(got.body.schedule.retention.keepLast, 5);
});

test('a disabled schedule stores nextDueAt null', async () => {
  const { app: a } = await app();
  const id = await server(a);
  const op = await loggedInAgent(a, 'pw', 'op');
  const put = await op.put(`/api/servers/${id}/instances/web/backup-schedule`).send({ enabled: false, kind: 'daily' });
  assert.equal(put.body.schedule.nextDueAt, null);
});

test('viewer cannot set a schedule (403); backup-runs starts empty', async () => {
  const { app: a } = await app();
  const id = await server(a);
  const view = await loggedInAgent(a, 'pw', 'view');
  assert.equal((await view.put(`/api/servers/${id}/instances/web/backup-schedule`).send({ enabled: true })).status, 403);
  const runs = await view.get('/api/backup-runs');
  assert.deepEqual(runs.body.runs, []);
});
