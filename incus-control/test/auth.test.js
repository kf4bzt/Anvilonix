import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

test('login rejects bad credentials, accepts good ones', async () => {
  const { app } = await makeApp();
  assert.equal((await request(app).post('/login').send({ username: 'admin', password: 'nope' })).status, 401);
  const ok = await request(app).post('/login').send({ username: 'admin', password: 'pw' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.role, 'admin');
});

test('/api requires a session; /api/me returns the identity', async () => {
  const { app } = await makeApp();
  assert.equal((await request(app).get('/api/me')).status, 401);
  const agent = await loggedInAgent(app);
  const me = await agent.get('/api/me');
  assert.equal(me.status, 200);
  // version is asserted separately (test/me-api.test.js) — not this test's concern, just
  // excluded here so this identity check isn't coupled to whatever the app version happens to be.
  const { version: _version, ...identity } = me.body;
  assert.deepEqual(identity, { username: 'admin', role: 'admin', twoFactor: false });
});

test('viewer is forbidden from admin user management', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get('/api/users')).status, 403);
});

test('an existing session loses admin access immediately after the user is demoted', async () => {
  const { app } = await makeApp({ users: [{ username: 'second-admin', role: 'admin' }] });
  const originalAdmin = await loggedInAgent(app);
  const secondAdmin = await loggedInAgent(app, 'pw', 'second-admin');
  const original = (await secondAdmin.get('/api/users')).body.find((user) => user.username === 'admin');

  assert.equal((await secondAdmin.put(`/api/users/${original.id}`).send({ role: 'viewer' })).status, 200);

  assert.equal((await originalAdmin.get('/api/users')).status, 403);
  const { version: _version2, ...demoted } = (await originalAdmin.get('/api/me')).body;
  assert.deepEqual(demoted, { username: 'admin', role: 'viewer', twoFactor: false });
});

test('an existing session is rejected immediately after the user is deleted', async () => {
  const { app } = await makeApp({ users: [{ username: 'operator', role: 'operator' }] });
  const admin = await loggedInAgent(app);
  const operator = await loggedInAgent(app, 'pw', 'operator');
  const target = (await admin.get('/api/users')).body.find((user) => user.username === 'operator');

  assert.equal((await admin.delete(`/api/users/${target.id}`)).status, 200);

  assert.equal((await operator.get('/api/me')).status, 401);
});
