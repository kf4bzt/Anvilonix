import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';

async function tmpStore() {
  const dir = await mkdtemp(join(tmpdir(), 'bkstore-'));
  return createBackupStore(join(dir, 'backups.json'));
}

test('setSchedule upserts and getSchedule/listSchedules read back', async () => {
  const s = await tmpStore();
  await s.setSchedule('srv1', 'web', { enabled: true, kind: 'daily', hour: 3, minute: 0, nextDueAt: 500, retention: { keepLast: 3, keepDays: 0 } });
  const got = await s.getSchedule('srv1', 'web');
  assert.equal(got.enabled, true);
  assert.equal(got.nextDueAt, 500);
  const all = await s.listSchedules();
  assert.ok(all['srv1 web']);
});

test('markRun updates nextDueAt/lastRunAt only for an existing schedule', async () => {
  const s = await tmpStore();
  assert.equal(await s.markRun('srv1', 'nope', { nextDueAt: 1 }), null);
  await s.setSchedule('srv1', 'web', { enabled: true, nextDueAt: 1 });
  const updated = await s.markRun('srv1', 'web', { nextDueAt: 999, lastRunAt: 'X' });
  assert.equal(updated.nextDueAt, 999);
  assert.equal(updated.lastRunAt, 'X');
});

test('recordRun prepends with id+timestamp; listRuns filters + caps', async () => {
  const s = await tmpStore();
  await s.recordRun({ serverId: 'srv1', instance: 'web', status: 'success' });
  await s.recordRun({ serverId: 'srv1', instance: 'db', status: 'failed' });
  const all = await s.listRuns({});
  assert.equal(all.length, 2);
  assert.ok(all[0].id && all[0].timestamp);
  assert.equal(all[0].instance, 'db'); // newest first
  const web = await s.listRuns({ instance: 'web' });
  assert.equal(web.length, 1);
});
