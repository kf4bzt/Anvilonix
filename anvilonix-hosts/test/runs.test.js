import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuns } from '../lib/runs.js';
import { fakeSpawn } from './helpers.js';

async function tmp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-runs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a run captures redacted output in order and records how it ended', async (t) => {
  const dir = await tmp(t);
  const spawn = fakeSpawn((child) => { child.stdout.write('one\ntoken=SECRETVALUE\n'); child.stderr.write('warn'); child.exit(0); });
  const runs = createRuns({ dir, spawnFn: spawn.fn });
  const { run, done } = await runs.start({ kind: 'scan', target: 'all', cmd: 'ansible-playbook', args: [], secrets: ['SECRETVALUE'] });
  assert.equal(runs.busy(), true);
  const final = await done;
  assert.equal(final.status, 'success');
  assert.equal(runs.busy(), false);
  const log = await runs.log(run.id);
  assert.match(log, /one\ntoken=\*\*\*\n/);
  assert.match(log, /warn\n/);
  assert.equal(await runs.log('../../etc/passwd'), null);
});

test('only one run at a time; a timeout stops the run', async (t) => {
  const dir = await tmp(t);
  const runs = createRuns({ dir, spawnFn: fakeSpawn(() => {}).fn });
  const { done } = await runs.start({ kind: 'scan', target: 'all', cmd: 'x', args: [], timeoutMs: 20 });
  await assert.rejects(() => runs.start({ kind: 'scan', target: 'all', cmd: 'x', args: [] }), (e) => e.status === 409);
  assert.equal((await done).status, 'timed-out');
});

test('keeps the newest runs and marks runs cut off by a restart as interrupted', async (t) => {
  const dir = await tmp(t);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.json'), JSON.stringify([{ id: '00000000-0000-0000-0000-000000000000', status: 'running' }]));
  const runs = createRuns({ dir, spawnFn: fakeSpawn((c) => c.exit(1)).fn, keep: 2 });
  await runs.recover();
  assert.equal((await runs.list())[0].status, 'interrupted');
  for (let i = 0; i < 3; i++) await (await runs.start({ kind: 'scan', target: 'all', cmd: 'x', args: [] })).done;
  const list = await runs.list();
  assert.equal(list.length, 2);
  assert.ok(list.every((r) => r.status === 'failed'));
});
