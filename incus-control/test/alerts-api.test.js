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

test('digest config round-trips through GET/PUT /api/alert-config alongside rules/webhook, defaulted when unset', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  const before = await admin.get('/api/alert-config');
  assert.deepEqual(before.body.config.digest, { enabled: false, intervalHours: 24 });
  assert.deepEqual(before.body.digestState, { lastRunAt: null, lastOk: null, lastError: null });
  const put = await admin.put('/api/alert-config').send({ digest: { enabled: true, intervalHours: 6 } });
  assert.equal(put.status, 200);
  const after = await admin.get('/api/alert-config');
  assert.deepEqual(after.body.config.digest, { enabled: true, intervalHours: 6 });
});

test('send-now posts a digest via the injected poster and updates digestState; is admin-only', async () => {
  const posts = [];
  const { app: a } = await makeApp({ postDigestWebhook: async (w, digest) => { posts.push({ w, digest }); } });
  const admin = await loggedInAgent(a);
  await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic' } });
  const res = await admin.post('/api/alert-config/digest/send-now');
  assert.equal(res.status, 200);
  assert.equal(posts.length, 1);
  assert.equal(res.body.digestState.lastOk, true);
  assert.notEqual(res.body.digestState.lastRunAt, null);

  const { app: b } = await makeApp({ users: [{ username: 'view', role: 'viewer' }] });
  const view = await loggedInAgent(b, 'pw', 'view');
  assert.equal((await view.post('/api/alert-config/digest/send-now')).status, 403);
});

test('send-now returns an error and does not update digestState when no webhook is configured', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  const res = await admin.post('/api/alert-config/digest/send-now');
  assert.equal(res.status, 400);
  const cfg = await admin.get('/api/alert-config');
  assert.equal(cfg.body.digestState.lastRunAt, null);
});

test('ntfy and a minimum severity are stored and returned; unknown values fall back', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  await admin.put('/api/alert-config').send({ webhook: { url: 'https://ntfy.sh/lab', flavor: 'ntfy', minSeverity: 'warning' } });
  assert.deepEqual((await admin.get('/api/alert-config')).body.config.webhook, { url: 'https://ntfy.sh/lab', flavor: 'ntfy', authHeader: '', minSeverity: 'warning' });
  await admin.put('/api/alert-config').send({ webhook: { url: 'https://x/hook', flavor: 'teams', minSeverity: 'loud' } });
  const w = (await admin.get('/api/alert-config')).body.config.webhook;
  assert.equal(w.flavor, 'generic');
  assert.equal(w.minSeverity, 'info');
});

test('rules added later appear with their defaults in the alert config', async () => {
  const { app: a } = await app();
  const admin = await loggedInAgent(a);
  const rules = (await admin.get('/api/alert-config')).body.config.rules;
  assert.deepEqual(rules.capacityForecast, { enabled: true, thresholdDays: 14 });
  assert.deepEqual(rules.instanceCpuSustained, { enabled: true, thresholdPct: 90, thresholdMinutes: 15 });
});
