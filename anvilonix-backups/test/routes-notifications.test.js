import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-notif-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}), ...extra });
  return app;
}

test('GET /api/notification-config is {configured:false} until one is saved; any authenticated role can read it', async (t) => {
  const app = await withApp(t, { users: [{ username: 'view', role: 'viewer' }] });
  const viewer = await loggedInAgent(app, 'pw', 'view');
  const res = await viewer.get('/api/notification-config');
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, false);
});

test('admin can save a webhook config; secret never echoes back', async (t) => {
  const app = await withApp(t);
  const admin = await loggedInAgent(app);
  const saved = await admin.put('/api/notification-config').send({ url: 'https://hooks.example.com/x', flavor: 'slack', authHeader: 'X-Token', secret: { token: 'shh' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.config.secretEnc, undefined);
  assert.equal(saved.body.config.secret, undefined);

  const loaded = await admin.get('/api/notification-config');
  assert.equal(loaded.body.configured, true);
  assert.equal(loaded.body.config.url, 'https://hooks.example.com/x');
  assert.equal(loaded.body.config.flavor, 'slack');
  assert.equal(loaded.body.config.secretEnc, undefined);
});

test('a non-admin cannot save or test the webhook config', async (t) => {
  const app = await withApp(t, { users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.put('/api/notification-config').send({ url: 'https://x', flavor: 'generic' })).status, 403);
  assert.equal((await op.post('/api/notification-config/test')).status, 403);
});

test('saving without ANVILONIX_SECRET set is rejected with 501', async (t) => {
  const app = await withApp(t, { anvilonixSecret: '' });
  const admin = await loggedInAgent(app);
  const res = await admin.put('/api/notification-config').send({ url: 'https://x', flavor: 'generic', secret: { token: 'a' } });
  assert.equal(res.status, 501);
});

test('POST /api/notification-config/test sends a real test event through the configured webhook', async (t) => {
  const calls = [];
  const app = await withApp(t, { postWebhook: async (target, event) => { calls.push({ target, event }); } });
  const admin = await loggedInAgent(app);
  await admin.put('/api/notification-config').send({ url: 'https://hooks.example.com/x', flavor: 'generic', authHeader: 'X-Token', secret: { token: 'shh' } });

  const res = await admin.post('/api/notification-config/test');
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target.url, 'https://hooks.example.com/x');
  assert.equal(calls[0].target.authValue, 'shh');
  assert.equal(calls[0].event.status, 'success');
});

test('POST /api/notification-config/test 400s when nothing is configured yet', async (t) => {
  const app = await withApp(t);
  const admin = await loggedInAgent(app);
  const res = await admin.post('/api/notification-config/test');
  assert.equal(res.status, 400);
});

test('ntfy is an accepted flavor, but its URL must name a topic; non-http URLs are refused', async (t) => {
  const app = await withApp(t);
  const admin = await loggedInAgent(app);
  const ok = await admin.put('/api/notification-config').send({ url: 'https://ntfy.sh/homelab-backups', flavor: 'ntfy' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.config.flavor, 'ntfy');
  const noTopic = await admin.put('/api/notification-config').send({ url: 'https://ntfy.sh/', flavor: 'ntfy' });
  assert.equal(noTopic.status, 400);
  assert.match(noTopic.body.error, /topic/);
  const bad = await admin.put('/api/notification-config').send({ url: 'file:///etc/passwd', flavor: 'generic' });
  assert.equal(bad.status, 400);
});
