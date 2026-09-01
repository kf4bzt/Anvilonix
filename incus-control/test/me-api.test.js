import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('/api/me includes the app version the server was constructed with', async () => {
  const { app } = await makeApp({ appVersion: 'v178' });
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/me');
  assert.equal(res.status, 200);
  assert.equal(res.body.version, 'v178');
});

test('/api/me falls back to a real version string when none is explicitly provided', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/me');
  assert.equal(typeof res.body.version, 'string');
  assert.ok(res.body.version.length > 0);
});
