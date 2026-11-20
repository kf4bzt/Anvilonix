import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { monitoringAlertRoutes, serviceAlertEvent } from '../routes/monitoringAlerts.js';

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
