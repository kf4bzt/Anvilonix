import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { monitoringAlertRoutes, serviceAlertEvent, resourceAlertEvent } from '../routes/monitoringAlerts.js';

const TOKEN = 'm'.repeat(40);
function app({ webhook, sendAlert }) {
  const a = express();
  a.use(express.json());
  a.use(monitoringAlertRoutes({ getAlertStore: () => ({ getConfig: async () => ({ webhook }) }), sendAlert, token: TOKEN }));
  return a;
}
const path = '/api/integrations/monitoring/v1/service-alerts';
const down = { event: 'down', name: 'Nextcloud', url: 'https://cloud.lab/status', error: 'HTTP 502', since: '2026-11-20T10:00:00Z', at: '2026-11-20T10:01:00Z' };

test('service events become critical alerts with a stable key', () => {
  const e = serviceAlertEvent(down);
  assert.equal(e.severity, 'critical');
  assert.equal(e.state, 'firing');
  assert.equal(e.title, 'Service down: Nextcloud');
  assert.match(e.message, /HTTP 502 \(https:\/\/cloud\.lab\/status\); down since/);
  const r = serviceAlertEvent({ ...down, event: 'recovered' });
  assert.equal(r.state, 'resolved');
  assert.equal(r.key, e.key);
  assert.equal(serviceAlertEvent({ ...down, event: 'other' }), null);
  assert.equal(serviceAlertEvent({ ...down, name: 'x'.repeat(101) }), null);
  assert.equal(serviceAlertEvent({ ...down, error: 'a\u0007b' }), null);
});

test('needs the monitoring token, then delivers through the configured webhook', async () => {
  const sent = [];
  const webhook = { url: 'https://ntfy.sh/lab', flavor: 'ntfy' };
  const a = app({ webhook, sendAlert: async (w, e) => sent.push([w, e]) });
  assert.equal((await request(a).post(path).send(down)).status, 401);
  assert.equal((await request(a).post(path).set('authorization', 'Bearer wrong').send(down)).status, 401);
  assert.equal((await request(a).post(path).set('authorization', `Bearer ${TOKEN}`).send({ event: 'down' })).status, 400);
  const ok = await request(a).post(path).set('authorization', `Bearer ${TOKEN}`).send(down);
  assert.deepEqual(ok.body, { delivered: true });
  assert.equal(sent[0][0], webhook);
  assert.equal(sent[0][1].title, 'Service down: Nextcloud');
});

test('no webhook is not an error; a failed delivery is reported; no token configured is 503', async () => {
  const none = await request(app({ webhook: null, sendAlert: async () => { throw new Error('unused'); } })).post(path).set('authorization', `Bearer ${TOKEN}`).send(down);
  assert.deepEqual(none.body, { delivered: false, reason: 'No alert webhook is configured' });
  const fail = await request(app({ webhook: { url: 'https://x/t' }, sendAlert: async () => { throw Object.assign(new Error('webhook responded 403'), { expose: true }); } })).post(path).set('authorization', `Bearer ${TOKEN}`).send(down);
  assert.equal(fail.status, 502);
  assert.match(fail.body.error, /webhook responded 403/);
  const a = express(); a.use(express.json()); a.use(monitoringAlertRoutes({ getAlertStore: () => ({}), sendAlert: async () => {}, token: '' }));
  assert.equal((await request(a).post(path).set('authorization', `Bearer ${TOKEN}`).send(down)).status, 503);
});

const resource = { key: 'cpu:["lab","default","web"]', rule: 'instance-cpu-sustained', subject: 'web', severity: 'warning', state: 'firing', title: 'web: CPU above 90% for 15 minutes', message: 'Average 96% of its 2-CPU limit.' };

test('resource events are validated and keyed under monitoring:', () => {
  assert.equal(resourceAlertEvent(resource).key, 'monitoring:cpu:["lab","default","web"]');
  for (const bad of [{ ...resource, rule: 'other' }, { ...resource, severity: 'info' }, { ...resource, state: 'odd' }, { ...resource, title: '' }, { ...resource, message: 'x'.repeat(1001) }, { ...resource, key: 'a\u0001' }]) assert.equal(resourceAlertEvent(bad), null);
});

test('Monitoring reads its four rules with defaults; resource alerts honour the rule switch and the minimum severity', async () => {
  const sent = [];
  let config = { webhook: { url: 'https://ntfy.sh/lab', flavor: 'ntfy', minSeverity: 'warning' }, rules: { instanceCpuSustained: { enabled: true, thresholdPct: 80, thresholdMinutes: 5 }, storagePressure: { enabled: true, thresholdPct: 70 } } };
  const a = express(); a.use(express.json());
  a.use(monitoringAlertRoutes({ getAlertStore: () => ({ getConfig: async () => config }), sendAlert: async (w, e) => sent.push(e), token: TOKEN }));
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.equal((await request(a).get('/api/integrations/monitoring/v1/rules')).status, 401);
  const rules = (await request(a).get('/api/integrations/monitoring/v1/rules').set(auth)).body.rules;
  assert.deepEqual(rules, { instanceCpuSustained: { enabled: true, thresholdPct: 80, thresholdMinutes: 5 }, instanceMemorySustained: { enabled: true, thresholdPct: 95, thresholdMinutes: 10 }, capacityForecast: { enabled: true, thresholdDays: 14 }, certificateExpiry: { enabled: true, thresholdDays: 14 } });
  const rpath = '/api/integrations/monitoring/v1/resource-alerts';
  assert.equal((await request(a).post(rpath).set(auth).send({ ...resource, rule: 'x' })).status, 400);
  assert.deepEqual((await request(a).post(rpath).set(auth).send(resource)).body, { delivered: true });
  assert.equal(sent[0].title, 'web: CPU above 90% for 15 minutes');
  config = { ...config, rules: { instanceCpuSustained: { enabled: false } } };
  assert.deepEqual((await request(a).post(rpath).set(auth).send(resource)).body, { delivered: false, reason: 'Rule is disabled' });
  // A resolution still goes out after the rule is switched off, so nothing is left hanging.
  assert.deepEqual((await request(a).post(rpath).set(auth).send({ ...resource, state: 'resolved' })).body, { delivered: true });
  config = { ...config, webhook: { ...config.webhook, minSeverity: 'critical' } };
  assert.deepEqual((await request(a).post(rpath).set(auth).send({ ...resource, rule: 'capacity-forecast' })).body, { delivered: false, reason: 'Below the webhook minimum severity' });
});

test('maintenance: Monitoring reads windows; covered service and resource alerts are held', async () => {
  const sent = [];
  const window = { id: 'w1', scope: { kind: 'service', name: 'Nextcloud' }, reason: 'Upgrade', startsAt: '2026-11-20T12:00:00Z', endsAt: '2026-11-20T13:00:00Z', createdBy: 'alice' };
  const maint = { current: async () => [window], covering: async (e) => (e.rule === 'service-down' && e.subject === 'Nextcloud' ? window : null) };
  const a = express(); a.use(express.json());
  a.use(monitoringAlertRoutes({ getAlertStore: () => ({ getConfig: async () => ({ webhook: { url: 'https://x/t' }, rules: {} }) }), sendAlert: async (_w, e) => sent.push(e), getMaintenance: () => maint, token: TOKEN }));
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.equal((await request(a).get('/api/integrations/monitoring/v1/maintenance')).status, 401);
  assert.deepEqual((await request(a).get('/api/integrations/monitoring/v1/maintenance').set(auth)).body.windows, [{ id: 'w1', scope: { kind: 'service', name: 'Nextcloud' }, reason: 'Upgrade', startsAt: '2026-11-20T12:00:00Z', endsAt: '2026-11-20T13:00:00Z' }]);
  assert.deepEqual((await request(a).post(path).set(auth).send(down)).body, { delivered: false, reason: 'Covered by a maintenance window' });
  assert.deepEqual((await request(a).post(path).set(auth).send({ ...down, name: 'Gitea' })).body, { delivered: true });
  assert.equal(resourceAlertEvent({ ...resource, serverId: 'lab' }).serverId, 'lab');
});

test('certificate expiry alerts are accepted and honour their rule switch', async () => {
  const sent = [];
  let config = { webhook: { url: 'https://ntfy.sh/lab', flavor: 'ntfy', minSeverity: 'info' }, rules: {} };
  const a = express(); a.use(express.json());
  a.use(monitoringAlertRoutes({ getAlertStore: () => ({ getConfig: async () => config }), sendAlert: async (w, e) => sent.push(e), token: TOKEN }));
  const cert = { key: 'certificate:git.example.com:443', rule: 'certificate-expiry', subject: 'Gitea', severity: 'warning', state: 'firing', title: 'Certificate for Gitea expires in 10 days', message: 'git.example.com:443, issued by R11.' };
  const auth = { authorization: `Bearer ${TOKEN}` }, rpath = '/api/integrations/monitoring/v1/resource-alerts';
  assert.deepEqual((await request(a).post(rpath).set(auth).send(cert)).body, { delivered: true });
  assert.deepEqual([sent[0].key, sent[0].rule, sent[0].severity], ['monitoring:certificate:git.example.com:443', 'certificate-expiry', 'warning']);
  config = { ...config, rules: { certificateExpiry: { enabled: false, thresholdDays: 14 } } };
  assert.deepEqual((await request(a).post(rpath).set(auth).send(cert)).body, { delivered: false, reason: 'Rule is disabled' });
});

test('Monitoring\'s alerts are kept in Control\'s alert history, delivered or not', async () => {
  const { mkdtemp } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path');
  const { createAlertStore } = await import('../lib/alertStore.js');
  const store = createAlertStore(join(await mkdtemp(join(tmpdir(), 'monhist-')), 'a.json'));
  const a = express(); a.use(express.json());
  a.use(monitoringAlertRoutes({ getAlertStore: () => store, sendAlert: async () => {}, token: TOKEN }));
  await request(a).post(path).set('authorization', `Bearer ${TOKEN}`).send(down).expect(200);
  const [h] = (await store.snapshot()).history;
  assert.deepEqual([h.rule, h.state, h.title, h.source], ['service-down', 'firing', 'Service down: Nextcloud', 'monitoring']);
  assert.ok(h.at);
});
