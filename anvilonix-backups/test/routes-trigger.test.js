import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-trigger-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    backupStorePath: join(dir, 'backups.json'),
    anvilonixSecret: 'test-anvilonix-secret',
    anvilonixTriggerToken: 'test-trigger-token',
    incusClientFactory: () => ({ createBackup: async (name, spec) => ({ status: 'Success', name: spec.name }), deleteBackup: async () => ({}) }),
    openBackupStream: async () => Readable.from(['fake tarball bytes']),
    ...extra,
  });
  return app;
}

async function post(app, path, token) {
  const supertest = (await import('supertest')).default;
  const req = supertest(app).post(path);
  return token === undefined ? req.send() : req.set('Authorization', `Bearer ${token}`).send();
}

// The trigger route responds as soon as the backup starts (see routes/trigger.js),
// not once it finishes — tests that care about the final outcome have to poll
// for the run to leave 'running' rather than assume it's done by the time the
// HTTP response arrives.
async function waitForRunDone(admin, { timeoutMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const runs = (await admin.get('/api/backup-runs')).body.runs;
    if (runs[0] && !['queued', 'running'].includes(runs[0].status)) return runs;
    if (Date.now() > deadline) throw new Error('timed out waiting for triggered backup run to finish');
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('POST /api/trigger/.../backup is 501 when ANVILONIX_TRIGGER_TOKEN is not set', async (t) => {
  const app = await withApp(t, { anvilonixTriggerToken: '' });
  const res = await post(app, '/api/trigger/sources/x/instances/y/backup', 'whatever');
  assert.equal(res.status, 501);
});

test('POST /api/trigger/.../backup is 401 with no bearer token or the wrong one', async (t) => {
  const app = await withApp(t);
  assert.equal((await post(app, '/api/trigger/sources/x/instances/y/backup')).status, 401);
  assert.equal((await post(app, '/api/trigger/sources/x/instances/y/backup', 'wrong')).status, 401);
});

test('POST /api/trigger/.../backup is 404 for an unknown source, without needing a session', async (t) => {
  const app = await withApp(t);
  const res = await post(app, '/api/trigger/sources/does-not-exist/instances/y/backup', 'test-trigger-token');
  assert.equal(res.status, 404);
});

test('POST /api/trigger/.../backup responds immediately (before the backup finishes) and records a completed run, with no remote target configured', async (t) => {
  const app = await withApp(t);
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, 'queued');
  assert.ok(res.body.runId);

  const runs = await waitForRunDone(admin);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, res.body.runId);
  assert.equal(runs[0].status, 'success');
  assert.ok(runs[0].name);
  assert.ok(runs[0].bytes > 0);
  assert.equal(runs[0].remoteStatus, '');
  assert.ok(runs[0].localLocation.endsWith(`/${source.id}/web-01/${runs[0].name}.tar.gz`));
  assert.equal(runs[0].location.availability, 'Archive present');
});

test('POST /api/trigger/.../backup also copies off-site when the instance has a schedule with a target, without the caller needing to know the target id', async (t) => {
  const app = await withApp(t, {
    makeUploader: () => ({ upload: async (stream) => { for await (const _ of stream); } }),
  });
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const target = (await admin.post('/api/backup-targets').send({ name: 'S3', type: 's3', config: { endpoint: 'x', bucket: 'b' }, secret: { accessKey: 'a', secretKey: 's' } })).body.target;
  await admin.put(`/api/sources/${source.id}/instances/web-01/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0, targetId: target.id });

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'queued');

  const runs = await waitForRunDone(admin);
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].remoteStatus, 'success');
  assert.equal(runs[0].remoteDestination, `S3 x / b/${source.id}/web-01/${runs[0].name}.tar.gz`);
});

// Once an export is dispatched, an error is not proof Incus stopped working on
// it, so the run needs review and further exports stay blocked (backupSafety.js).
test('POST /api/trigger/.../backup marks a run for review and blocks exports when the export fails', async (t) => {
  const app = await withApp(t, {
    incusClientFactory: () => ({ createBackup: async () => { throw new Error('incus unreachable'); }, deleteBackup: async () => ({}) }),
  });
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const res = await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  // The response reports the backup as started, not its (not-yet-known) outcome —
  // the request that queues the work has already succeeded at this point.
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'queued');

  const runs = await waitForRunDone(admin);
  assert.equal(runs[0].status, 'needs-review');

  // A second export is refused until an operator inspects the first.
  await post(app, `/api/trigger/sources/${source.id}/instances/web-01/backup`, 'test-trigger-token');
  const after = await waitForRunDone(admin);
  assert.equal(after[0].status, 'deferred');
  assert.match(after[0].error, /needs operator inspection/);
});

test('one-time destination overrides policy without changing the schedule; invalid targets never start', async t => {
  let copies = 0;
  const app = await withApp(t, { anvilonixStatusToken: 'read-token', makeUploader: () => ({ upload: async stream => { copies++; for await (const _ of stream); } }) });
  const admin = await loggedInAgent(app);
  const source = (await admin.post('/api/sources').send({ name:'lab', type:'incus', apiUrl:'https://x:8443', fingerprint:'AA', clientCert:'c',clientKey:'k' })).body.source;
  const target = (await admin.post('/api/backup-targets').send({ name:'Vault',type:'s3',config:{endpoint:'x',bucket:'b'},secret:{accessKey:'private-access',secretKey:'private-secret'} })).body.target;
  const schedulePath = `/api/sources/${source.id}/instances/web-01/backup-schedule`;
  await admin.put(schedulePath).send({enabled:true,kind:'daily',hour:3,minute:0,targetId:target.id});
  const before=(await admin.get(schedulePath)).body;
  const request=(await import('supertest')).default;
  const status=await request(app).get('/api/status').set('Authorization','Bearer read-token');
  assert.equal(status.body.capabilities.backupDestinationSelection,true);
  assert.deepEqual(status.body.backupDestinations.targets,[{id:target.id,name:'Vault',type:'s3'}]);
  assert.ok(!JSON.stringify(status.body).includes('private-secret'));
  const path=`/api/trigger/sources/${source.id}/instances/web-01/backup`;
  const trigger=destination=>request(app).post(path).set('Authorization','Bearer test-trigger-token').send({destination});
  assert.equal((await trigger({mode:'target',targetId:'missing'})).status,400);
  assert.equal((await admin.get('/api/backup-runs')).body.runs.length,0);
  assert.equal((await trigger({mode:'local'})).status,200);
  await waitForRunDone(admin);assert.equal(copies,0);
  assert.equal((await trigger({mode:'target',targetId:target.id})).status,200);
  const runs=await waitForRunDone(admin);assert.equal(copies,1);assert.equal(runs[0].remoteStatus,'success');
  assert.equal(runs[0].destination.targetId,target.id);
  assert.deepEqual((await admin.get(schedulePath)).body,before);
});
