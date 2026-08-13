import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /metrics is unauthenticated and reports servers + up, with no active alerts', async () => {
  const { app } = await makeApp();
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  // No login/session cookie is used for this request — that's the point: Prometheus can't do one.
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/plain/);
  assert.match(res.text, /^incus_control_up 1$/m);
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

test('GET /metrics reflects backup run outcomes from the backup store', async () => {
  const { app, dir } = await makeApp();
  const admin = await loggedInAgent(app);
  const addRes = await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const serverId = addRes.body.id;
  const backupsFile = {
    schemaVersion: 1,
    schedules: {},
    targets: {},
    // newest-first, matching how backupStore.recordRun stores them (unshift)
    runs: [
      { id: 'r3', serverId, instance: 'web', status: 'success', startedAt: '2026-01-03T00:00:00Z', finishedAt: '2026-01-03T00:01:00Z', bytes: 100, name: 'snap-3', error: '' },
      { id: 'r2', serverId, instance: 'db', status: 'failed', startedAt: '2026-01-02T00:00:00Z', finishedAt: '2026-01-02T00:01:00Z', bytes: 0, name: '', error: 'disk full' },
      { id: 'r1', serverId, instance: 'web', status: 'failed', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z', bytes: 0, name: '', error: 'timeout' },
    ],
  };
  await writeFile(join(dir, 'backups.json'), JSON.stringify(backupsFile, null, 2));
  const res = await request(app).get('/metrics');
  assert.equal(res.status, 200);
  assert.match(res.text, /^incus_control_backup_runs_recorded\{status="success"\} 1$/m);
  assert.match(res.text, /^incus_control_backup_runs_recorded\{status="failed"\} 2$/m);
  // web's most recent run (r3) succeeded — the older failed run (r1) must not win
  assert.match(res.text, new RegExp(`incus_control_backup_last_run_success\\{server="tardis-lab",server_id="${serverId}",instance="web"\\} 1`));
  assert.match(res.text, new RegExp(`incus_control_backup_last_run_success\\{server="tardis-lab",server_id="${serverId}",instance="db"\\} 0`));
  assert.match(res.text, new RegExp(`incus_control_backup_last_run_timestamp_seconds\\{server="tardis-lab",server_id="${serverId}",instance="web"\\} ${Math.round(Date.parse('2026-01-03T00:01:00Z') / 1000)}`));
});
