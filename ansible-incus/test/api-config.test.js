import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/config hides secrets', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.body.passwordHash, undefined);
  assert.equal(res.body.sessionSecret, undefined);
});

test('PUT /api/config updates controllerIp only from whitelist', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.put('/api/config').send({ controllerIp: '10.0.0.9', passwordHash: 'HACK' });
  assert.equal(res.status, 200);
  assert.equal(res.body.controllerIp, '10.0.0.9');
  const again = await agent.get('/api/config');
  assert.equal(again.body.controllerIp, '10.0.0.9');
  // ensure passwordHash was NOT overwritten to HACK: login with original password still works
  const relogin = await (await import('supertest')).default.agent(app).post('/login').send({ username: 'admin', password: 'pw' });
  assert.equal(relogin.status, 200);
});
