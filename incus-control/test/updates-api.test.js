import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/updates is readable by any authenticated role (no secrets in this payload)', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const a = await admin.get('/api/updates');
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} });
  const v = await viewer.get('/api/updates');
  assert.equal(v.status, 200);
});
