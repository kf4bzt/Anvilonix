import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';
import { createBackupScheduler } from '../lib/backupScheduler.js';

async function withStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return createBackupStore(join(dir, 'backups.json'));
}

test('tick runs due schedules, advances nextDueAt, records a success run', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, retention: { keepLast: 0, keepDays: 0 }, nextDueAt: 1000 });
  const clock = 1000;
  const calls = [];
  const scheduler = createBackupScheduler({
    store, clock: () => clock,
    runBackup: async ({ sourceId, instance }) => { calls.push(`${sourceId} ${instance}`); return { name: 'backup-x', bytes: 42, localLocation: '/storage/archive', remoteDestination: 'S3 nas / bucket/archive' }; },
  });
  await scheduler.tick();
  assert.deepEqual(calls, ['src-1 web-01']);
  const updated = await store.getSchedule('src-1', 'web-01');
  assert.ok(updated.nextDueAt > 1000);
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].name, 'backup-x');
  assert.equal(runs[0].bytes, 42);
  assert.equal(runs[0].localLocation, '/storage/archive');
  assert.equal(runs[0].remoteDestination, 'S3 nas / bucket/archive');
});

test('a failing run still advances nextDueAt and records a failed run — never wedges the schedule', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const scheduler = createBackupScheduler({ store, clock: () => 1000, runBackup: async () => { throw new Error('incus unreachable'); } });
  await scheduler.tick();
  const updated = await store.getSchedule('src-1', 'web-01');
  assert.ok(updated.nextDueAt > 1000);
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'failed');
  assert.match(runs[0].error, /incus unreachable/);
});

test('a successful local backup with a failed remote copy still counts as a success run, but records remoteStatus/remoteError', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => ({ name: 'backup-x', bytes: 42, remoteStatus: 'failed', remoteError: 'garage unreachable' }),
  });
  await scheduler.tick();
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'success');
  assert.equal(runs[0].remoteStatus, 'failed');
  assert.match(runs[0].remoteError, /garage unreachable/);
});

test('a failed remote copy calls notifyFailure even though the run itself is a success', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const notifications = [];
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => ({ name: 'backup-x', bytes: 42, remoteStatus: 'failed', remoteError: 'garage unreachable' }),
    notifyFailure: async (n) => { notifications.push(n); },
  });
  await scheduler.tick();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].error, 'garage unreachable');
});

test('disabled or not-yet-due schedules are left alone', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'disabled', { enabled: false, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  await store.setSchedule('src-1', 'future', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 5000 });
  const calls = [];
  const scheduler = createBackupScheduler({ store, clock: () => 1000, runBackup: async ({ instance }) => { calls.push(instance); return { name: 'x' }; } });
  await scheduler.tick();
  assert.deepEqual(calls, []);
});

test('due runs are serialized, never overlapping', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  await store.setSchedule('src-1', 'b', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let concurrent = 0; let maxConcurrent = 0;
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => { concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent); await new Promise((r) => setTimeout(r, 5)); concurrent--; return { name: 'x' }; },
  });
  await scheduler.tick();
  assert.equal(maxConcurrent, 1);
});

test('an overlapping tick() call is a no-op while one is already running', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let running = 0;
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => { running++; await new Promise((r) => setTimeout(r, 20)); return { name: 'x' }; },
  });
  const p1 = scheduler.tick();
  const p2 = scheduler.tick(); // should return immediately, doing nothing
  await Promise.all([p1, p2]);
  assert.equal(running, 1);
});

test('a failed run calls the injected notifyFailure with sourceId/instance/error', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const notifications = [];
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => { throw new Error('incus unreachable'); },
    notifyFailure: async (n) => { notifications.push(n); },
  });
  await scheduler.tick();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].sourceId, 'src-1');
  assert.equal(notifications[0].instance, 'web-01');
  assert.match(notifications[0].error, /incus unreachable/);
});

test('a successful run never calls notifyFailure', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let called = false;
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async () => ({ name: 'backup-x', bytes: 1 }),
    notifyFailure: async () => { called = true; },
  });
  await scheduler.tick();
  assert.equal(called, false);
});

test('notifyFailure itself throwing never breaks the tick or blocks other due schedules', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  await store.setSchedule('src-1', 'b', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const ran = [];
  const scheduler = createBackupScheduler({
    store, clock: () => 1000,
    runBackup: async ({ instance }) => { ran.push(instance); throw new Error('boom'); },
    notifyFailure: async () => { throw new Error('webhook unreachable'); },
  });
  await scheduler.tick();
  assert.deepEqual(ran, ['a', 'b']);
  const runs = await store.listRuns();
  assert.equal(runs.length, 2);
});

test('tick works fine with no notifyFailure injected at all (optional)', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const scheduler = createBackupScheduler({ store, clock: () => 1000, runBackup: async () => { throw new Error('x'); } });
  await scheduler.tick(); // must not throw
  const runs = await store.listRuns();
  assert.equal(runs[0].status, 'failed');
});

test('start()/stop() runs an immediate catch-up tick and can be torn down cleanly', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'a', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  let calls = 0;
  const scheduler = createBackupScheduler({ store, clock: () => 1000, intervalMs: 3600_000, runBackup: async () => { calls++; return { name: 'x' }; } });
  scheduler.start();
  await new Promise((r) => setTimeout(r, 20)); // let the immediate catch-up tick settle
  scheduler.stop();
  assert.equal(calls, 1);
});

test('a run ending in needs-review notifies with that status', async (t) => {
  const store = await withStore(t);
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', minute: 0, nextDueAt: 1000 });
  const notifications = [];
  const scheduler = createBackupScheduler({
    store, clock: () => 1000, notifyFailure: async (n) => { notifications.push(n); },
    runBackup: async () => { throw Object.assign(new Error('completion could not be confirmed'), { backupUncertain: true }); },
  });
  await scheduler.tick();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].status, 'needs-review');
  assert.match(notifications[0].error, /could not be confirmed/);
});

test('a deferral streak alerts once after deferralAlertMs, not on every retry, and a new streak can alert again', async (t) => {
  const store = await withStore(t);
  const start = Date.parse('2026-11-04T02:00:00Z');
  await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'daily', hour: 2, minute: 0, nextDueAt: start });
  let now = start; let outcome = 'defer';
  const notifications = [];
  const scheduler = createBackupScheduler({
    store, clock: () => now, deferralAlertMs: 60 * 60000, notifyFailure: async (n) => { notifications.push(n); },
    runBackup: async () => {
      if (outcome === 'defer') throw Object.assign(new Error('Full coverage is unavailable'), { backupDeferred: true });
      return { name: 'backup-x', bytes: 1 };
    },
  });
  const retry = async () => { now = (await store.getSchedule('src-1', 'web-01')).nextDueAt; await scheduler.tick(); };

  await scheduler.tick(); // 02:00, streak starts
  assert.equal((await store.getSchedule('src-1', 'web-01')).deferredSince, new Date(start).toISOString());
  for (let i = 0; i < 3; i++) await retry(); // 02:15–02:45: under an hour
  assert.equal(notifications.length, 0);
  await retry(); // 03:00: an hour in, alert
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].status, 'deferred');
  assert.equal(notifications[0].since, new Date(start).toISOString());
  assert.match(notifications[0].error, /Full coverage/);
  for (let i = 0; i < 4; i++) await retry(); // still deferring: no repeats
  assert.equal(notifications.length, 1);

  outcome = 'ok'; await retry(); // the blocker clears: streak ends
  const cleared = await store.getSchedule('src-1', 'web-01');
  assert.equal(cleared.deferredSince, undefined);
  assert.equal(cleared.deferralAlerted, undefined);

  outcome = 'defer'; now = cleared.nextDueAt; await scheduler.tick(); // next day: a new streak
  for (let i = 0; i < 4; i++) await retry();
  assert.equal(notifications.length, 2);
});
