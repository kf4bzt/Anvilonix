import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('GET /metrics is unauthenticated and reports servers + up, with no active alerts', async () => {
  const { app } = await makeApp();
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  // No login/session cookie is used for this request — that's the point: Prometheus can't do one.
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/plain/);
  assert.match(res.text, /^incus_control_up 1$/m);
  assert.match(res.text, new RegExp(`^incus_control_build_info\\{version="${escapeRe(version)}",node_version="[^"]+"\\} 1$`, 'm'));
  assert.match(res.text, /^incus_control_servers_total 1$/m);
  assert.match(res.text, /incus_control_server_reachable\{server="tardis-lab",server_id="[^"]+"\} 1/);
  assert.match(res.text, /^incus_control_alerts_active\{severity="critical"\} 0$/m);
  assert.match(res.text, /^incus_control_alerts_active\{severity="warning"\} 0$/m);
});

test('GET /metrics reflects active alerts from the alert store, including an unreachable server', async () => {
  const { app, dir } = await makeApp();
  const admin = await loggedInAgent(app);
  const addRes = await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const serverId = addRes.body.id;
  const alertsFile = {
    schemaVersion: 1,
    config: { rules: {}, webhook: null },
    active: {
      [`${serverId}:server-unreachable:`]: { key: `${serverId}:server-unreachable:`, rule: 'server-unreachable', serverId, subject: '', severity: 'critical', title: 'x', message: 'x', state: 'active', firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z' },
      [`${serverId}:storage-pressure:default`]: { key: `${serverId}:storage-pressure:default`, rule: 'storage-pressure', serverId, subject: 'default', severity: 'warning', title: 'y', message: 'y', state: 'active', firstSeen: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z' },
    },
    history: [],
    evaluatorState: { seenRunning: [], lastRunCursor: null },
  };
  await writeFile(join(dir, 'alerts.json'), JSON.stringify(alertsFile, null, 2));
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.text, /^incus_control_alerts_active\{severity="critical"\} 1$/m);
  assert.match(res.text, /^incus_control_alerts_active\{severity="warning"\} 1$/m);
  assert.match(res.text, new RegExp(`incus_control_server_reachable\\{server="tardis-lab",server_id="${serverId}"\\} 0`));
});

test('GET /metrics reflects backup run outcomes from Anvilonix\'s status API (Phase 6 — no longer the local backup store)', async () => {
  // Anvilonix's status API reports only the latest run per source/instance (see
  // routes/status.js in anvilonix-backups), not full history — the runs-recorded
  // gauge's meaning narrowed accordingly (see lib/prometheusMetrics.js's HELP text).
  const fetchAnvilonixStatus = async () => ({
    sources: [{ id: 'src-1', name: 'tardis-lab', type: 'incus' }],
    resources: [
      { sourceId: 'src-1', instance: 'web', backupCount: 3, latestBackup: { name: 'snap-3', bytes: 100, createdAt: '2026-01-03T00:01:00Z' }, schedule: null, lastRun: { status: 'success', startedAt: '2026-01-03T00:00:00Z', finishedAt: '2026-01-03T00:01:00Z' } },
      { sourceId: 'src-1', instance: 'db', backupCount: 1, latestBackup: { name: '', bytes: 0, createdAt: '2026-01-02T00:01:00Z' }, schedule: null, lastRun: { status: 'failed', startedAt: '2026-01-02T00:00:00Z', finishedAt: '2026-01-02T00:01:00Z' } },
    ],
    storage: { bytesUsed: 100, backupCount: 4 },
  });
  const { app } = await makeApp({ anvilonixUrl: 'http://anvilonix:8080', anvilonixStatusToken: 'tok', fetchAnvilonixStatus });
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.text, /^incus_control_backup_runs_recorded\{status="success"\} 1$/m);
  assert.match(res.text, /^incus_control_backup_runs_recorded\{status="failed"\} 1$/m);
  assert.match(res.text, /incus_control_backup_last_run_success\{source="tardis-lab",source_id="src-1",instance="web"\} 1/);
  assert.match(res.text, /incus_control_backup_last_run_success\{source="tardis-lab",source_id="src-1",instance="db"\} 0/);
  assert.match(res.text, new RegExp(`incus_control_backup_last_run_timestamp_seconds\\{source="tardis-lab",source_id="src-1",instance="web"\\} ${Math.round(Date.parse('2026-01-03T00:01:00Z') / 1000)}`));
});

test('GET /metrics degrades gracefully (no backup gauges, no error) when Anvilonix is unreachable', async () => {
  const { app } = await makeApp({ anvilonixUrl: 'http://anvilonix:8080', anvilonixStatusToken: 'tok', fetchAnvilonixStatus: async () => null });
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.text, /^incus_control_backup_runs_recorded\{status="success"\} 0$/m);
  assert.equal(res.text.includes('incus_control_backup_last_run_success{'), false);
});

test('GET /metrics has no confidence gauge for a server until its confidence has actually been evaluated once, then reflects the cached score', async () => {
  const clientFactory = () => async () => ({
    listInstances: async () => [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {}, ipv4: '10.0.0.2' }],
    getResources: async () => ({ cpu: { total: 4 }, memory: { used: 1, total: 8 } }),
    listStoragePools: async () => [],
    storagePoolResources: async () => ({}),
    listSnapshots: async () => [],
  });
  const { app } = await makeApp({ clientFactory: clientFactory() });
  const admin = await loggedInAgent(app);
  const addRes = await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const serverId = addRes.body.id;

  const before = await request(app).get('/metrics');
  assert.equal(before.text.includes('incus_control_confidence_score{'), false);

  const confRes = await admin.get(`/api/servers/${serverId}/confidence`);
  assert.equal(confRes.status, 200);
  const expectedScore = confRes.body.infrastructure.score;

  const after = await request(app).get('/metrics');
  assert.match(after.text, new RegExp(`incus_control_confidence_score\\{server="tardis-lab",server_id="${serverId}"\\} ${expectedScore}$`, 'm'));
  assert.match(after.text, /^incus_control_confidence_last_evaluated_timestamp_seconds\{server="tardis-lab",server_id="[^"]+"\} \d+$/m);
});

test('GET /metrics also picks up a confidence score cached via GET /api/overview (Fleet Overview)', async () => {
  const clientFactory = () => async () => ({
    listInstances: async () => [],
    getResources: async () => ({ cpu: { total: 4 }, memory: { used: 1, total: 8 } }),
    listStoragePools: async () => [],
    storagePoolResources: async () => ({}),
    listSnapshots: async () => [],
  });
  const { app } = await makeApp({ clientFactory: clientFactory() });
  const admin = await loggedInAgent(app);
  const addRes = await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const serverId = addRes.body.id;
  await admin.get('/api/overview');
  const res = await request(app).get('/metrics');
  assert.match(res.text, new RegExp(`incus_control_confidence_score\\{server="tardis-lab",server_id="${serverId}"\\} \\d+$`, 'm'));
});
