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
  const { version: _version, ...identity } = me.body;
  assert.deepEqual(identity, { username: 'admin', role: 'admin' });
});

test('logout ends the session', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  assert.equal((await agent.get('/api/me')).status, 200);
  assert.equal((await agent.post('/logout')).status, 200);
  assert.equal((await agent.get('/api/me')).status, 401);
});

test('an unknown session user (e.g. after deletion) is rejected on the next request', async () => {
  const { app, usersPath } = await makeApp({ users: [{ username: 'operator', role: 'operator' }] });
  const operator = await loggedInAgent(app, 'pw', 'operator');
  assert.equal((await operator.get('/api/me')).status, 200);

  const { createUserStore } = await import('../lib/userStore.js');
  const store = createUserStore(usersPath);
  const target = (await store.list()).find((u) => u.username === 'operator');
  await store.remove(target.id);

  assert.equal((await operator.get('/api/me')).status, 401);
});
