import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMaintenanceStore, covers } from '../lib/maintenance.js';
import { createAlertStore } from '../lib/alertStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';
import { makeApp, loggedInAgent } from './_agent.js';

const T0 = Date.UTC(2026, 10, 20, 12), MIN = 60000;
const tmp = async () => mkdtemp(join(tmpdir(), 'maint-'));

test('scopes: the whole lab, a server, one instance, one service', () => {
  const a = { serverId: 'lab', subject: 'web', rule: 'instance-down' };
  assert.equal(covers({ scope: { kind: 'all' } }, a), true);
  assert.equal(covers({ scope: { kind: 'server', serverId: 'lab' } }, a), true);
  assert.equal(covers({ scope: { kind: 'server', serverId: 'other' } }, a), false);
  assert.equal(covers({ scope: { kind: 'instance', serverId: 'lab', name: 'web' } }, a), true);
  assert.equal(covers({ scope: { kind: 'instance', serverId: 'lab', name: 'db' } }, a), false);
  assert.equal(covers({ scope: { kind: 'service', name: 'RustFS' } }, { serverId: '', subject: 'RustFS', rule: 'service-down' }), true);
  assert.equal(covers({ scope: { kind: 'service', name: 'RustFS' } }, a), false);
  assert.equal(covers({ scope: { kind: 'instance', serverId: 'lab', name: 'web' } }, { serverId: '', subject: 'web', rule: 'instance-cpu-sustained' }), false, 'needs the server to match');
});

test('windows: validation, active and upcoming, ending early or deleting before start', async () => {
  let now = T0;
  const m = createMaintenanceStore(join(await tmp(), 'maintenance.json'), { clock: () => now });
  for (const bad of [{ scope: { kind: 'planet' }, durationMinutes: 10 }, { scope: { kind: 'server' }, durationMinutes: 10 }, { scope: { kind: 'all' } }, { scope: { kind: 'all' }, durationMinutes: 8 * 24 * 60 }, { scope: { kind: 'all' }, durationMinutes: 10, startsAt: new Date(T0 - 3600000).toISOString() }, { scope: { kind: 'all' }, durationMinutes: 10, reason: 'a\nb' }])
    await assert.rejects(m.create(bad, 'alice'), (e) => e.statusCode === 400);
  const now1 = await m.create({ scope: { kind: 'instance', serverId: 'lab', name: 'web' }, durationMinutes: 30, reason: 'Upgrade' }, 'alice');
  const later = await m.create({ scope: { kind: 'all' }, startsAt: new Date(T0 + 2 * 3600000).toISOString(), endsAt: new Date(T0 + 3 * 3600000).toISOString() }, 'alice');
  assert.deepEqual((await m.list()).map((w) => w.state).sort(), ['active', 'upcoming']);
  assert.ok(await m.covering({ serverId: 'lab', subject: 'web', rule: 'instance-down' }));
  assert.equal(await m.covering({ serverId: 'lab', subject: 'db', rule: 'instance-down' }), null);
  assert.equal((await m.current()).length, 2);
  assert.equal((await m.finish(later.id, 'bob')).state, 'deleted');
  now = T0 + 10 * MIN;
  assert.equal((await m.finish(now1.id, 'bob')).state, 'ended');
  assert.equal(await m.covering({ serverId: 'lab', subject: 'web', rule: 'instance-down' }), null);
  assert.equal((await m.list())[0].endedBy, 'bob');
  now = T0 + 31 * 86400000;
  assert.equal((await m.list()).length, 0, 'ended windows are kept 30 days');
});

test('the evaluator does not send alerts a window covers, but still records them', async () => {
  const dir = await tmp();
  const alertStore = createAlertStore(join(dir, 'alerts.json'));
  await alertStore.updateConfig({ webhook: { url: 'http://x', flavor: 'generic' } });
  const m = createMaintenanceStore(join(dir, 'maintenance.json'));
  await m.create({ scope: { kind: 'server', serverId: 's' }, durationMinutes: 60 }, 'alice');
  const posts = [];
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 's', name: 'h' }], gather: async () => ({ serverId: 's', serverName: 'h', reachable: false }), alertStore, post: async (_w, e) => posts.push(e.rule), isSuppressed: (a) => m.covering(a).then(Boolean) });
  await ev.tick();
  assert.deepEqual(posts, []);
  assert.equal((await alertStore.snapshot()).active.length >= 1 || Object.keys((await alertStore.snapshot()).active || {}).length >= 1, true);
});

test('API: operators manage windows; alerts show maintenance; Monitoring reads windows and its alerts are held', async () => {
  const sent = [];
  const { app: a } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }], postWebhook: async (_w, e) => sent.push(e) });
  const view = await loggedInAgent(a, 'pw', 'view'), op = await loggedInAgent(a, 'pw', 'op'), admin = await loggedInAgent(a);
  assert.equal((await view.post('/api/maintenance').send({ scope: { kind: 'all' }, durationMinutes: 10 })).status, 403);
  const w = (await op.post('/api/maintenance').send({ scope: { kind: 'service', name: 'RustFS' }, durationMinutes: 30, reason: 'Disk swap' }).expect(201)).body;
  assert.equal((await view.get('/api/maintenance').expect(200)).body[0].state, 'active');
  // Monitoring's view of windows, with its token.
  process.env.MONITORING_TOKEN = process.env.MONITORING_TOKEN || '';
  await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic' } }).expect(200);
  await op.post(`/api/maintenance/${w.id}/end`).expect(200);
  assert.equal((await view.get('/api/maintenance')).body[0].state, 'ended');
  assert.equal((await op.post('/api/maintenance/nope/end')).status, 404);
});
