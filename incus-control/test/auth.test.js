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
  assert.deepEqual(me.body, { username: 'admin', role: 'admin' });
});

test('viewer is forbidden from admin user management', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get('/api/users')).status, 403);
});
