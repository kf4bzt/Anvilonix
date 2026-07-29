import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function app(posts = []) {
  return makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }], backupSecret: 'sek', postWebhook: async (w, e) => { posts.push({ w, e }); } });
}

test('feed is any-authed; config is admin-only; secret is write-only', async () => {
  const { app: a } = await app();
  const view = await loggedInAgent(a, 'pw', 'view');
  assert.equal((await view.get('/api/alerts')).status, 200);
  assert.equal((await view.get('/api/alert-config')).status, 403);
  const admin = await loggedInAgent(a);
  const put = await admin.put('/api/alert-config').send({ rules: { storagePressure: { enabled: true, thresholdPct: 70 } }, webhook: { url: 'http://x', flavor: 'slack', secret: { token: 'T' } } });
  assert.equal(put.status, 200);
  const got = await admin.get('/api/alert-config');
  assert.equal(got.body.config.rules.storagePressure.thresholdPct, 70);
  assert.equal(got.body.config.webhook.secretEnc, undefined);      // never returned
  assert.equal(got.body.webhookConfigured, true);
  assert.equal(JSON.stringify(got.body).includes('"T"'), false);   // token never leaves
});

test('test-webhook posts via the injected poster; ack is operator', async () => {
  const posts = [];
  const { app: a } = await app(posts);
  const admin = await loggedInAgent(a);
  await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic' } });
  const res = await admin.post('/api/alert-config/test');
  assert.equal(res.status, 200);
  assert.equal(posts.length, 1);
  const view = await loggedInAgent(a, 'pw', 'view');
  assert.equal((await view.post('/api/alerts/s:x:/ack')).status, 403); // viewer can't ack
});

test('setting a webhook secret without BACKUP_SECRET is 501', async () => {
  const { app: a } = await makeApp({ backupSecret: '' });
  const admin = await loggedInAgent(a);
  const res = await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic', secret: { token: 'T' } } });
  assert.equal(res.status, 501);
});
