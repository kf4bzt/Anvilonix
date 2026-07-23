import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('admin can CRUD servers; validation rejects bad input', async () => {
  const { app } = await makeApp();
  const ad = await loggedInAgent(app);
  assert.deepEqual((await ad.get('/api/servers')).body, []);
  const bad = await ad.post('/api/servers').send({ name: '', apiUrl: 'http://x', fingerprint: '' });
  assert.equal(bad.status, 400);
  const created = await ad.post('/api/servers').send({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'aa:bb:cc' });
  assert.equal(created.status, 201);
  assert.equal(created.body.createdBy, 'admin');
  const id = created.body.id;
  assert.equal((await ad.put(`/api/servers/${id}`).send({ name: 'renamed' })).body.name, 'renamed');
  assert.equal((await ad.put(`/api/servers/${id}`).send({ apiUrl: 'http://x' })).status, 400);
  assert.equal((await ad.put(`/api/servers/${id}`).send({ name: '' })).status, 400);
  assert.equal((await ad.delete(`/api/servers/${id}`)).status, 200);
  assert.equal((await ad.put(`/api/servers/${id}`).send({ name: 'x' })).status, 404);
});

test('non-admin can list but cannot manage servers', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  const list = await op.get('/api/servers');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body), 'operator can read the server list');
  assert.equal((await op.post('/api/servers').send({ name: 'x', apiUrl: 'https://y:8443', fingerprint: 'z' })).status, 403);
  assert.equal((await op.put('/api/servers/any').send({ name: 'x' })).status, 403);
  assert.equal((await op.delete('/api/servers/any')).status, 403);
});
