import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduleStore } from '../lib/scheduleStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'sched-'));
  return createScheduleStore(join(dir, 'schedules.json'));
}

test('add then list; defaults enabled true, lastRun/lastResult null', async () => {
  const s = await store();
  const e = await s.add({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  assert.match(e.id, /^[0-9a-f-]{36}$/i);
  assert.equal(e.enabled, true);
  assert.equal(e.lastRun, null);
  assert.deepEqual((await s.list())[0].playbook, 'site.yml');
});

test('update patches and persists; remove deletes', async () => {
  const s = await store();
  const e = await s.add({ folderId: 'f1', playbook: 'a.yml', cron: '* * * * *' });
  const upd = await s.update(e.id, { enabled: false, lastResult: 'success' });
  assert.equal(upd.enabled, false);
  assert.equal((await s.list())[0].lastResult, 'success');
  assert.equal(await s.update('nope', {}), undefined);
  assert.equal(await s.remove(e.id), true);
  assert.deepEqual(await s.list(), []);
  assert.equal(await s.remove('nope'), false);
});
