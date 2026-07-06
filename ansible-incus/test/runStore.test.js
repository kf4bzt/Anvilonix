import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunStore } from '../lib/runStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'runs-'));
  return { store: createRunStore(dir), dir };
}

test('create + list returns the run as running', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'adhoc', target: 'all' });
  assert.match(run.id, /^[0-9a-f-]{36}$/i);
  assert.equal(run.status, 'running');
  const list = await s.list();
  assert.equal(list[0].id, run.id);
});

test('appendLog preserves order under rapid concurrent calls', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'adhoc', target: 't' });
  const lines = Array.from({ length: 50 }, (_, i) => `line-${i}\n`);
  await Promise.all(lines.map((l) => s.appendLog(run.id, l)));
  assert.equal(await s.readLog(run.id), lines.join(''));
});

test('appendLog + readLog round-trips', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'adhoc', target: 'all' });
  await s.appendLog(run.id, 'line one\n');
  await s.appendLog(run.id, 'line two\n');
  assert.equal(await s.readLog(run.id), 'line one\nline two\n');
});

test('finish updates status, exitCode, endedAt', async () => {
  const { store: s } = await store();
  const run = await s.create({ type: 'playbook', target: 'f1:site.yml' });
  const done = await s.finish(run.id, { status: 'success', exitCode: 0 });
  assert.equal(done.status, 'success');
  assert.equal(done.exitCode, 0);
  assert.ok(done.endedAt);
  assert.equal((await s.list())[0].status, 'success');
});

test('concurrent creates do not clobber the index', async () => {
  const { store: s } = await store();
  const [a, b] = await Promise.all([
    s.create({ type: 'playbook', target: 'f1:a.yml' }),
    s.create({ type: 'adhoc', target: 'adhoc:all:ping' }),
  ]);
  const ids = (await s.list()).map((r) => r.id);
  assert.ok(ids.includes(a.id));
  assert.ok(ids.includes(b.id));
  assert.equal((await s.list()).length, 2);
});
