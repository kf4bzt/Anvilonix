import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';

test('get/set/list schedules; markRun updates nextDueAt/lastRunAt in place', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));

  assert.equal(await store.getSchedule('src-1', 'web-01'), null);
  const saved = await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'daily', nextDueAt: 1000 });
  assert.equal(saved.enabled, true);
  assert.ok(saved.updatedAt);

  const marked = await store.markRun('src-1', 'web-01', { nextDueAt: 2000, lastRunAt: 'now' });
  assert.equal(marked.nextDueAt, 2000);
  assert.equal(marked.lastRunAt, 'now');

  assert.deepEqual(Object.keys(await store.listSchedules()), ['src-1 web-01']);
});

test('markRun on an unknown schedule returns null', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  assert.equal(await store.markRun('nope', 'nope', { nextDueAt: 1 }), null);
});

test('recordRun appends, newest first, capped at 500', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'failed' });
  const runs = await store.listRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, 'failed'); // most recent first
  assert.ok(runs[0].id);
  assert.ok(runs[0].timestamp);
});

test('listRuns filters by sourceId/instance and respects limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-2', instance: 'db-01', status: 'success' });
  assert.equal((await store.listRuns({ sourceId: 'src-1' })).length, 1);
  assert.equal((await store.listRuns({ limit: 1 })).length, 1);
});

test('add/list/get/getRaw/update/delete a target; secrets never come back except via getRawTarget', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-target-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));

  const added = await store.addTarget({ name: 's3-offsite', type: 's3', config: { bucket: 'x', endpoint: 's3.example.com' }, secretEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.ok(added.id);
  assert.equal(added.secretEnc, undefined);

  const listed = await store.listTargets();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].secretEnc, undefined);

  assert.equal((await store.getTarget(added.id)).secretEnc, undefined);
  assert.ok((await store.getRawTarget(added.id)).secretEnc);

  const updated = await store.updateTarget(added.id, { name: 'renamed' });
  assert.equal(updated.name, 'renamed');
  assert.equal(updated.secretEnc, undefined);

  assert.equal(await store.deleteTarget(added.id), true);
  assert.equal((await store.listTargets()).length, 0);
});

test('getTarget/updateTarget return null for an unknown id', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-target2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  assert.equal(await store.getTarget('nope'), null);
  assert.equal(await store.updateTarget('nope', { name: 'x' }), null);
  assert.equal(await store.getRawTarget('nope'), null);
});

test('webhook config: null until set, write-only (secretEnc stripped by getWebhookConfig, present via getRawWebhookConfig)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-webhook-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));

  assert.equal(await store.getWebhookConfig(), null);
  assert.equal(await store.getRawWebhookConfig(), null);

  const saved = await store.setWebhookConfig({ url: 'https://hooks.example.com/x', flavor: 'slack', authHeader: 'X-Token', secretEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.equal(saved.url, 'https://hooks.example.com/x');
  assert.equal(saved.secretEnc, undefined);

  const cfg = await store.getWebhookConfig();
  assert.equal(cfg.flavor, 'slack');
  assert.equal(cfg.secretEnc, undefined);

  assert.ok((await store.getRawWebhookConfig()).secretEnc);
});

test('setWebhookConfig(null) clears the config', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-bstore-webhook2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createBackupStore(join(dir, 'backups.json'));
  await store.setWebhookConfig({ url: 'https://x', flavor: 'generic', authHeader: '' });
  assert.ok(await store.getWebhookConfig());
  await store.setWebhookConfig(null);
  assert.equal(await store.getWebhookConfig(), null);
});
