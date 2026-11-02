import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent, healthyHost } from './_agent.js';

// The manual "Back up now" route responds as soon as the run is recorded
// (fire-and-poll, see routes/backups.js), not once it finishes — tests that
// care about the outcome have to poll for the run to leave 'queued'/'running' rather
// than assume it's done by the time the HTTP response arrives. Mirrors the
// identical helper in test/routes-trigger.test.js.
async function waitForRunDone(agent, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const runs = (await agent.get('/api/backup-runs')).body.runs;
    if (runs[0] && !['queued', 'running'].includes(runs[0].status)) return runs;
    if (Date.now() > deadline) throw new Error('timed out waiting for manual backup run to finish');
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('create -> list -> download -> delete a backup, persisted to the local target', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const fakeIncusClientFactory = () => ({
    createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }),
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-09-04T00:00:00Z' }],
    deleteBackup: async () => ({}),
  });

  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'test-anvilonix-secret',
    incusClientFactory: fakeIncusClientFactory,
    openBackupStream: async () => Readable.from(['fake tarball bytes']),
  });
  const agent = await loggedInAgent(app);

  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(created.status, 200);
  assert.equal(created.body.status, 'queued');
  assert.ok(created.body.runId);

  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
  const name = runs[0].name;
  assert.ok(name.startsWith('backup-'));

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.backups.length, 1);
  // Reflects what's actually in storage (the real created name), not the fake
  // Incus client's listBackups — the route never calls that for listing.
  assert.equal(listed.body.backups[0].name, name);
  assert.ok(!Number.isNaN(Date.parse(listed.body.backups[0].createdAt)));
  assert.equal(listed.body.backups[0].file, `web-01-${name}.tar.gz`);
  assert.equal(listed.body.backups[0].bytes, Buffer.byteLength('fake tarball bytes'));

  // application/octet-stream isn't auto-parsed by supertest — read the raw bytes ourselves.
  const dl = await agent.get(`/api/sources/${src.id}/instances/web-01/backups/${name}/download`)
    .buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
  assert.equal(dl.status, 200);
  assert.equal(dl.body.toString('utf8'), 'fake tarball bytes');
  assert.match(dl.headers['content-disposition'], /web-01-.*\.tar\.gz/);

  const del = await agent.delete(`/api/sources/${src.id}/instances/web-01/backups/${name}`);
  assert.equal(del.status, 200);

  const dlAfterDelete = await agent.get(`/api/sources/${src.id}/instances/web-01/backups/${name}/download`);
  assert.equal(dlAfterDelete.status, 404);
});

test('listing reads Anvilonix\'s own storage, never the source — regression for a live bug', async (t) => {
  // The create route deletes the on-source copy right after export (by design:
  // Anvilonix's durable copy is the one in its own storage). A list route that
  // queried the source instead would therefore always see nothing, even for a
  // backup that genuinely exists — this reproduces exactly that bug and pins
  // the fix: listBackups on the fake client always throws, list must still work.
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-route5-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({
      createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }),
      listBackups: async () => { throw new Error('list route must never call this'); },
      deleteBackup: async () => ({}),
    }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(created.status, 200);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.backups.map((b) => b.name), [runs[0].name]);
});

test('a viewer can list and download but not create or delete', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ listBackups: async () => [] }),
    users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get(`/api/sources/${src.id}/instances/web-01/backups`)).status, 200);
  assert.equal((await viewer.post(`/api/sources/${src.id}/instances/web-01/backups`)).status, 403);
  assert.equal((await viewer.delete(`/api/sources/${src.id}/instances/web-01/backups/backup-1`)).status, 403);
});

test('rejects a backup name that fails validation before touching storage', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-route3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  assert.equal((await agent.get(`/api/sources/${src.id}/instances/web-01/backups/../../etc/backups/download`)).status, 404);
  assert.equal((await agent.delete(`/api/sources/${src.id}/instances/web-01/backups/${encodeURIComponent('../etc')}`)).status, 400);
});

test('operating against an unknown source 404s', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-route4-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  assert.equal((await agent.get('/api/sources/nope/instances/web-01/backups')).status, 404);
});

test('GET/PUT backup-schedule round-trips; only operator+ can set it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x',
    incusClientFactory: () => ({}), users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3 })).status, 403);

  const put = await admin.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, keepLast: 5 });
  assert.equal(put.status, 200);
  assert.equal(put.body.schedule.kind, 'daily');
  assert.ok(put.body.schedule.nextDueAt);

  const got = await viewer.get(`/api/sources/${src.id}/instances/web-01/backup-schedule`);
  assert.equal(got.body.schedule.retention.keepLast, 5);
});

test('PUT backup-schedule with enabled:false clears nextDueAt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-sched2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  await agent.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3 });
  const put = await agent.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: false, kind: 'daily', hour: 3 });
  assert.equal(put.body.schedule.nextDueAt, null);
});

test('GET backup-schedule for an instance with none set returns null, not an error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-sched3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const res = await agent.get(`/api/sources/${src.id}/instances/web-01/backup-schedule`);
  assert.equal(res.status, 200);
  assert.equal(res.body.schedule, null);
});

test('GET /api/backup-runs returns recorded runs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-runs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app, appLocals } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}),
  });
  const agent = await loggedInAgent(app);
  await appLocals.backupStore.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success', name: 'backup-20260904-000000', bytes: 987654 });
  await appLocals.backupStore.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'failed', error: 'boom' });
  const res = await agent.get('/api/backup-runs');
  assert.equal(res.status, 200);
  assert.equal(res.body.runs.length, 2);
  // A successful run's archive filename, same format the download endpoint uses.
  const success = res.body.runs.find((r) => r.status === 'success');
  assert.equal(success.file, 'web-01-backup-20260904-000000.tar.gz');
  assert.equal(success.bytes, 987654);
  // A failed run never produced a file — no name to build one from.
  const failed = res.body.runs.find((r) => r.status === 'failed');
  assert.equal(failed.file, '');
});

test('POST .../backups with a targetId also copies local -> remote', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-remote-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const uploaded = [];
  const fakeRemote = { upload: async (stream, key) => { uploaded.push(key); for await (const _ of stream); } };
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({ createBackup: async () => {}, deleteBackup: async () => {} }),
    openBackupStream: async () => Readable.from(['bytes']),
    makeUploader: () => fakeRemote,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const target = (await agent.post('/api/backup-targets').send({ name: 'offsite', type: 's3', config: {}, secret: {} })).body.target;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`).send({ targetId: target.id });
  assert.equal(created.status, 200);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].remoteStatus, 'success');
  assert.deepEqual(uploaded, [`${src.id}/web-01/${runs[0].name}.tar.gz`]);
});

test('POST .../backups without a targetId never touches a remote uploader', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-remote2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({ createBackup: async () => {}, deleteBackup: async () => {} }),
    openBackupStream: async () => Readable.from(['bytes']),
    makeUploader: () => { throw new Error('must not be called without a targetId'); },
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(created.status, 200);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].remoteStatus, '');
});

test('POST .../backups with an unknown targetId still succeeds locally (best-effort remote)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-remote3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({ createBackup: async () => {}, deleteBackup: async () => {} }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`).send({ targetId: 'nope' });
  assert.equal(created.status, 200);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
});

test('a scheduled run with a targetId copies local -> remote and prunes remote by retention', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-sched-remote-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remoteFiles = new Map(); // key -> chunks, for a realistic list()/remove() round-trip
  const fakeRemote = {
    upload: async (stream, key) => { const chunks = []; for await (const c of stream) chunks.push(c); remoteFiles.set(key, chunks); },
    list: async (prefix) => [...remoteFiles.keys()].filter((k) => k.startsWith(prefix)),
    remove: async (key) => { remoteFiles.delete(key); },
  };
  const { app, appLocals } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ createBackup: async () => {}, deleteBackup: async () => {} }),
    openBackupStream: async () => Readable.from(['bytes']),
    makeUploader: () => fakeRemote,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const target = (await agent.post('/api/backup-targets').send({ name: 'offsite', type: 's3', config: {}, secret: {} })).body.target;
  await agent.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'hourly', minute: 0, keepLast: 1, targetId: target.id });

  // Force two ticks (two backups, keepLast:1 -> the older one gets pruned both
  // locally and remotely). Directly drives the scheduler rather than waiting
  // on a real interval, same technique backupScheduler.test.js uses. backupName()
  // has only second resolution, so the two ticks are spaced >1s apart —
  // otherwise both backups could land on the identical name/key, silently
  // collapsing to one remote object and making the prune assertion below
  // pass trivially regardless of whether pruning actually ran.
  const schedule = await appLocals.backupStore.getSchedule(src.id, 'web-01');
  await appLocals.backupStore.setSchedule(src.id, 'web-01', { ...schedule, nextDueAt: 0 });
  await appLocals.backupScheduler.tick();
  const afterFirstTick = await fakeRemote.list(`${src.id}/web-01/`);
  assert.equal(afterFirstTick.length, 1);

  await new Promise((r) => setTimeout(r, 1100));
  const schedule2 = await appLocals.backupStore.getSchedule(src.id, 'web-01');
  await appLocals.backupStore.setSchedule(src.id, 'web-01', { ...schedule2, nextDueAt: 0 });
  await appLocals.backupScheduler.tick();

  const remaining = await fakeRemote.list(`${src.id}/web-01/`);
  assert.equal(remaining.length, 1); // pruned down to keepLast:1, same as local
  assert.notEqual(remaining[0], afterFirstTick[0]); // the newer copy survived, not the first
});

test('POST .../backups/:backup/restore deletes the existing instance and imports the backup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  // The instance exists while it is backed up (the safety preflight looks it
  // up), then is gone by the time of the restore, which imports it fresh.
  let restoring = false;
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({
      createBackup: async () => {}, deleteBackup: async () => {},
      getInstance: async () => {
        if (!restoring) return healthyHost.getInstance();
        const e = new Error('not found'); e.statusCode = 404; throw e;
      },
      restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
    }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');

  restoring = true;
  const restored = await agent.post(`/api/sources/${src.id}/instances/web-01/backups/${runs[0].name}/restore`);
  assert.equal(restored.status, 200);
  assert.deepEqual(calls, ['restore web-01']);
});

test('a viewer cannot restore', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}), users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.post(`/api/sources/${src.id}/instances/web-01/backups/backup-1/restore`)).status, 403);
});

test('rejects an invalid backup name on restore before touching anything', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-restore3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), backupStorePath: join(dir, 'backups.json'), anvilonixSecret: 'x', incusClientFactory: () => ({}) });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  assert.equal((await agent.post(`/api/sources/${src.id}/instances/web-01/backups/${encodeURIComponent('../etc')}/restore`)).status, 400);
});

test('POST .../backups on a docker source uses the docker collector, not performBackup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-docker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fakeDockerClientFactory = () => ({
    inspectContainer: async () => { calls.push('inspectContainer'); return { Config: { Image: 'nginx' }, Mounts: [{ Type: 'volume', Name: 'web-01-data', Destination: '/data' }] }; },
    getArchive: async () => { calls.push('getArchive'); return Readable.from(['fake vol tar']); },
  });
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ createBackup: async () => { throw new Error('must not use the incus collector for a docker source'); } }),
    dockerClientFactory: fakeDockerClientFactory,
    tmpDir: dir,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: 'ca', clientCert: 'c', clientKey: 'k' })).body.source;
  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(created.status, 200);
  const runs = await waitForRunDone(agent);
  assert.equal(runs[0].status, 'success');
  assert.ok(runs[0].name.startsWith('backup-'));
  assert.deepEqual(calls, ['inspectContainer', 'getArchive']);
});

test('POST .../restore on a docker source uses the docker collector, not restoreBackup', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-docker-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fakeDockerClientFactory = () => ({
    inspectContainer: async () => { calls.push('inspectContainer'); const e = new Error('no such container'); e.statusCode = 404; throw e; },
    createContainer: async (name) => { calls.push('createContainer'); return { Id: 'new-id' }; },
    startContainer: async () => { calls.push('startContainer'); },
  });
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ deleteInstance: async () => { throw new Error('must not use the incus collector for a docker source'); } }),
    dockerClientFactory: fakeDockerClientFactory,
    tmpDir: dir,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: 'ca', clientCert: 'c', clientKey: 'k' })).body.source;

  // Stage a fake backup archive directly in local storage — restore reads from
  // storageTarget, never re-derives it from a live create in this test.
  const { localTarget } = await import('../lib/storageTargets/local.js');
  const { remoteKey } = await import('../lib/remoteKey.js');
  const tar = (await import('tar-stream')).default;
  const { createGzip } = await import('node:zlib');
  const { PassThrough } = await import('node:stream');
  const target = localTarget({ root: join(dir, 'storage') });
  const pack = tar.pack();
  pack.entry({ name: 'inspect.json' }, JSON.stringify({ Config: { Image: 'nginx' }, HostConfig: {}, Mounts: [] }));
  pack.finalize();
  const gz = new PassThrough();
  pack.pipe(createGzip()).pipe(gz);
  await target.upload(gz, remoteKey(src.id, 'web-01', 'backup-1'));

  const res = await agent.post(`/api/sources/${src.id}/instances/web-01/backups/backup-1/restore`);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['inspectContainer', 'createContainer', 'startContainer']);
});

test('a manual "Back up now" is pruned by the instance\'s own schedule retention, just like a scheduled run', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-manual-retention-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }), deleteBackup: async () => ({}) }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  await agent.put(`/api/sources/${src.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, keepLast: 1 });

  const first = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(first.status, 200);
  const firstRuns = await waitForRunDone(agent);
  assert.equal(firstRuns[0].status, 'success');
  await new Promise((r) => setTimeout(r, 1100)); // distinct second-resolution backup name
  const second = await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(second.status, 200);
  const secondRuns = await waitForRunDone(agent);
  assert.equal(secondRuns[0].status, 'success');
  assert.notEqual(firstRuns[0].name, secondRuns[0].name);

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(listed.body.backups.length, 1);
  assert.equal(listed.body.backups[0].name, secondRuns[0].name);
});

test('a manual "Back up now" with no schedule set accumulates normally (no regression)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bk-manual-noschedule-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'x',
    incusClientFactory: () => ({ createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }), deleteBackup: async () => ({}) }),
    openBackupStream: async () => Readable.from(['bytes']),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  await waitForRunDone(agent);
  await new Promise((r) => setTimeout(r, 1100));
  await agent.post(`/api/sources/${src.id}/instances/web-01/backups`);
  await waitForRunDone(agent);

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/backups`);
  assert.equal(listed.body.backups.length, 2);
});
