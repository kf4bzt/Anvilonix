import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server.js';
import { createIncidents } from '../incidents.js';

const TOKEN = 't'.repeat(40);
async function listen(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => s.close(r)));
  return `http://127.0.0.1:${s.address().port}`;
}

test('a service under maintenance is not counted toward uptime; others are', async (t) => {
  const now = Date.now();
  const control = await listen(t, (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/maintenance')) return res.end(JSON.stringify({ schemaVersion: 1, windows: [{ id: 'w', scope: { kind: 'service', name: 'Planned' }, reason: 'Upgrade', startsAt: new Date(now - 60000).toISOString(), endsAt: new Date(now + 3600000).toISOString() }] }));
    if (req.url.endsWith('/rules')) return res.end(JSON.stringify({ schemaVersion: 1, rules: {} }));
    res.end(JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), servers: [], nodes: [], storage: [], workloads: [] }));
  });
  const broken = await listen(t, (_req, res) => { res.statusCode = 503; res.end('down'); });
  const dir = await mkdtemp(join(tmpdir(), 'mon-maint-'));
  const app = await start({ PORT: '0', HOST: '127.0.0.1', INCUS_CONTROL_URL: control, MONITORING_TOKEN: TOKEN, MONITOR_PASSWORD: 'p'.repeat(16), HISTORY_FILE: join(dir, 'history.json'), NOTIFY_URL: '', POLL_SECONDS: '10',
    SERVICE_CHECKS_JSON: JSON.stringify([{ name: 'Planned', url: `${broken}/health` }, { name: 'Other', url: `${broken}/health` }]) });
  t.after(() => app.stop());
  for (let i = 0; i < 50 && !app.history.has('service:Other:up'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(app.history.has('service:Other:up'), true);
  assert.equal(app.history.has('service:Planned:up'), false);
});

test('an outage during maintenance is recorded as planned', async () => {
  const inc = createIncidents({ clock: () => Date.UTC(2026, 10, 20) });
  await inc.observe({ event: 'down', name: 'Planned', since: '2026-11-20T00:00:00.000Z', at: '2026-11-20T00:00:30.000Z', error: 'HTTP 503', maintenance: true });
  await inc.observe({ event: 'down', name: 'Other', since: '2026-11-20T00:00:00.000Z', at: '2026-11-20T00:00:30.000Z', error: 'HTTP 503' });
  assert.deepEqual(inc.recent().map((i) => [i.name, i.maintenance === true]), [['Other', false], ['Planned', true]]);
});
