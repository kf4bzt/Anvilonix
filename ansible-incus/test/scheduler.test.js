import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from '../lib/scheduler.js';

function fakeCron() {
  const jobs = [];
  return {
    jobs,
    validate: () => true,
    schedule: (expr, fn) => { const job = { expr, fn, stopped: false, stop() { this.stopped = true; } }; jobs.push(job); return job; },
  };
}
function memStore(initial = []) {
  let list = [...initial];
  return {
    list: async () => list.map((s) => ({ ...s })),
    update: async (id, patch) => { const e = list.find((s) => s.id === id); if (e) Object.assign(e, patch); return e; },
    _raw: () => list,
  };
}

test('reload registers a job per enabled schedule only', async () => {
  const cron = fakeCron();
  const store = memStore([
    { id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true },
    { id: 'b', folderId: 'f', playbook: 'b.yml', cron: '* * * * *', enabled: false },
  ]);
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  assert.equal(cron.jobs.length, 1);
});

test('firing runs the playbook and records lastRun/lastResult', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const seen = [];
  const scheduler = createScheduler({ store, runPlaybook: async (x) => { seen.push(x); return { status: 'success' }; }, cron });
  await scheduler.reload();
  await cron.jobs[0].fn(); // simulate a cron firing
  assert.deepEqual(seen[0], { folderId: 'f', playbook: 'a.yml' });
  assert.equal(store._raw()[0].lastResult, 'success');
  assert.ok(store._raw()[0].lastRun);
});

test('already-running run is recorded as skipped', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const scheduler = createScheduler({ store, runPlaybook: async () => { throw new Error('already running'); }, cron });
  await scheduler.reload();
  await scheduler.fire('a');
  assert.equal(store._raw()[0].lastResult, 'skipped');
});

test('reload stops previously registered jobs', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  const first = cron.jobs[0];
  await scheduler.reload();
  assert.equal(first.stopped, true);
});

test('a store failure during fire does not throw (daemon stays alive)', async () => {
  const cron = fakeCron();
  const store = memStore([{ id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true }]);
  store.update = async () => { throw new Error('disk full'); };
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  await assert.doesNotReject(() => scheduler.fire('a'));
});

test('reload skips schedules whose cron expression is invalid', async () => {
  const cron = fakeCron();
  cron.validate = (e) => e !== 'INVALID';
  const store = memStore([
    { id: 'a', folderId: 'f', playbook: 'a.yml', cron: '* * * * *', enabled: true },
    { id: 'b', folderId: 'f', playbook: 'b.yml', cron: 'INVALID', enabled: true },
  ]);
  const scheduler = createScheduler({ store, runPlaybook: async () => ({ status: 'success' }), cron });
  await scheduler.reload();
  assert.equal(cron.jobs.length, 1);
});
