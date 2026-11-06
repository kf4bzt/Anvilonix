import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';
import { makeApp, loggedInAgent } from './_agent.js';

async function withLockedApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-lock-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'backups.json');
  await createBackupStore(path).claimBackupExport({ id: 'left', sourceId: 'src', instance: 'linkwarden', startedAt: '2026-11-05T19:11:04.734Z', observation: { host: 'incus-lab02' } });
  const { app } = await makeApp({ backupStorePath: path, anvilonixSecret: 'x', incusClientFactory: () => ({}), ...extra });
  return app;
}
const good = { leaseId: 'left', confirmInstance: 'linkwarden', note: 'incus operation list empty on incus-lab02' };

test('any signed-in role sees the lock; only an admin can release it', async (t) => {
  const app = await withLockedApp(t, { users: [{ username: 'op', role: 'operator' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  const seen = await op.get('/api/backup-safety');
  assert.equal(seen.status, 200);
  assert.equal(seen.body.blocked, true);
  assert.equal(seen.body.active.instance, 'linkwarden');
  assert.equal((await op.post('/api/backup-safety/release').send(good)).status, 403);
});

test('release needs the current lock ID, the instance name typed back and a note', async (t) => {
  const app = await withLockedApp(t);
  const admin = await loggedInAgent(app);
  assert.equal((await admin.post('/api/backup-safety/release').send({ ...good, leaseId: 'old' })).status, 409);
  const wrong = await admin.post('/api/backup-safety/release').send({ ...good, confirmInstance: 'docker-host' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /linkwarden/);
  assert.equal((await admin.post('/api/backup-safety/release').send({ ...good, note: 'ok' })).status, 400);
  const done = await admin.post('/api/backup-safety/release').send(good);
  assert.equal(done.status, 200);
  assert.equal(done.body.release.username, 'admin');
  const after = await admin.get('/api/backup-safety');
  assert.equal(after.body.blocked, false);
  assert.equal(after.body.lastRelease.note, good.note);
  assert.equal((await admin.post('/api/backup-safety/release').send(good)).status, 409);
});
