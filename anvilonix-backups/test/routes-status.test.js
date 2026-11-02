import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent } from './_agent.js';

// The manual "Back up now" route responds as soon as the run is recorded
// (fire-and-poll, see routes/backups.js), not once it finishes.
async function waitForRunDone(agent, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const runs = (await agent.get('/api/backup-runs')).body.runs;
    if (runs[0] && !['queued', 'running'].includes(runs[0].status)) return runs;
    if (Date.now() > deadline) throw new Error('timed out waiting for manual backup run to finish');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-status-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'test-anvilonix-secret',
    anvilonixStatusToken: 'test-status-token',
    ...extra,
  });
  return app;
}

test('GET /api/status is 501 when ANVILONIX_STATUS_TOKEN is not set', async (t) => {
  const app = await withApp(t, { anvilonixStatusToken: '' });
  const res = await request(app);
  assert.equal(res.status, 501);
});

async function request(app) {
  const supertest = (await import('supertest')).default;
  return supertest(app).get('/api/status');
}

test('GET /api/status is 401 with no bearer token or the wrong one', async (t) => {
  const app = await withApp(t);
  const supertest = (await import('supertest')).default;
  assert.equal((await supertest(app).get('/api/status')).status, 401);
  assert.equal((await supertest(app).get('/api/status').set('Authorization', 'Bearer wrong')).status, 401);
});

test('GET /api/status with the right token returns sources, resources, and storage totals', async (t) => {
  const app = await withApp(t, {
    incusClientFactory: () => ({ createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }), deleteBackup: async () => ({}) }),
    openBackupStream: async () => Readable.from(['fake tarball bytes']),
    dockerClientFactory: () => ({
      inspectContainer: async () => ({ Config: { Image: 'nginx' }, Mounts: [] }),
      getArchive: async () => Readable.from(['fake vol bytes']),
    }),
  });
  const supertest = (await import('supertest')).default;
  const admin = await loggedInAgent(app);

  const incusSrc = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const dockerSrc = (await admin.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: 'ca', clientCert: 'c', clientKey: 'k' })).body.source;

  // Two backups on the same incus-source instance (no schedule — an on-demand
  // resource must still show up, per the plan's design decision).
  await admin.post(`/api/sources/${incusSrc.id}/instances/web-01/backups`);
  await waitForRunDone(admin);
  // second backup a beat later so the two get distinct timestamp-based names
  await new Promise((r) => setTimeout(r, 1100));
  await admin.post(`/api/sources/${incusSrc.id}/instances/web-01/backups`);
  const second = (await waitForRunDone(admin))[0];

  // One scheduled instance on the docker source.
  await admin.put(`/api/sources/${dockerSrc.id}/instances/app-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0 });
  await admin.post(`/api/sources/${dockerSrc.id}/instances/app-01/backups`);
  await waitForRunDone(admin);

  // A schedule with no backup taken yet — must still appear in `schedules`
  // even though it has no entry in `resources` (grouped from storage, which
  // has nothing for this instance yet).
  await admin.put(`/api/sources/${dockerSrc.id}/instances/app-02/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 4, minute: 0 });

  const res = await supertest(app).get('/api/status').set('Authorization', 'Bearer test-status-token');
  assert.equal(res.status, 200);

  const sourceIds = res.body.sources.map((s) => s.id).sort();
  assert.deepEqual(sourceIds, [incusSrc.id, dockerSrc.id].sort());
  assert.equal(res.body.sources.find((s) => s.id === incusSrc.id).clientCert, undefined);

  const web01 = res.body.resources.find((r) => r.sourceId === incusSrc.id && r.instance === 'web-01');
  assert.ok(web01, 'on-demand resource with no schedule must still appear');
  assert.equal(web01.backupCount, 2);
  assert.equal(web01.latestBackup.name, second.name);
  assert.equal(web01.schedule, null);

  const app01 = res.body.resources.find((r) => r.sourceId === dockerSrc.id && r.instance === 'app-01');
  assert.ok(app01);
  assert.equal(app01.backupCount, 1);
  assert.ok(app01.schedule && app01.schedule.enabled);

  assert.equal(res.body.storage.backupCount, 3);
  assert.ok(res.body.storage.bytesUsed > 0);

  const app01Schedule = res.body.schedules.find((s) => s.sourceId === dockerSrc.id && s.instance === 'app-01');
  assert.ok(app01Schedule && app01Schedule.schedule.enabled);
  const app02Schedule = res.body.schedules.find((s) => s.sourceId === dockerSrc.id && s.instance === 'app-02');
  assert.ok(app02Schedule, 'a schedule with no backup yet must still appear in schedules');
  assert.equal(res.body.resources.find((r) => r.instance === 'app-02'), undefined, 'but not in resources, since it has no backup on disk');
});
