import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackupScheduler } from '../lib/backupScheduler.js';

function fakeStore(schedules) {
  return {
    marks: [], runs: [],
    async listSchedules() { return schedules; },
    async markRun(serverId, instance, patch) { this.marks.push({ serverId, instance, patch }); return {}; },
    async recordRun(run) { this.runs.push(run); return run; },
  };
}

test('tick runs due schedules, records success, and advances nextDueAt', async () => {
  const store = fakeStore({ ['s web']: { enabled: true, nextDueAt: 500, kind: 'daily', hour: 3, minute: 0, retention: {} } });
  const ran = [];
  const sched = createBackupScheduler({ store, clock: () => 1000, runBackup: async (e) => { ran.push(e.instance); return { name: 'backup-x', bytes: 7 }; } });
  await sched.tick();
  assert.deepEqual(ran, ['web']);
  assert.equal(store.runs[0].status, 'success');
  assert.equal(store.runs[0].name, 'backup-x');
  assert.ok(store.marks[0].patch.nextDueAt > 1000); // advanced into the future
});

test('a failing runBackup is recorded failed but still advances the schedule', async () => {
  const store = fakeStore({ ['s db']: { enabled: true, nextDueAt: 100, kind: 'hourly', minute: 0, retention: {} } });
  const sched = createBackupScheduler({ store, clock: () => 1000, runBackup: async () => { throw new Error('boom'); } });
  await sched.tick();
  assert.equal(store.runs[0].status, 'failed');
  assert.match(store.runs[0].error, /boom/);
  assert.equal(store.marks.length, 1); // nextDueAt still advanced
});

test('not-yet-due and disabled schedules are skipped', async () => {
  const store = fakeStore({
    ['s later']: { enabled: true, nextDueAt: 5000, kind: 'daily', hour: 3, minute: 0, retention: {} },
    ['s off']: { enabled: false, nextDueAt: 1, kind: 'daily', hour: 3, minute: 0, retention: {} },
  });
  const ran = [];
  const sched = createBackupScheduler({ store, clock: () => 1000, runBackup: async (e) => { ran.push(e.instance); return {}; } });
  await sched.tick();
  assert.deepEqual(ran, []);
});
