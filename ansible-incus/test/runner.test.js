import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createRunStore } from '../lib/runStore.js';
import { createRunner } from '../lib/runner.js';

// Build a fake child that emits given stdout lines then closes with `code`.
function fakeChild({ code = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => child.emit('close', null, 'SIGTERM');
  child._run = (lines) => {
    queueMicrotask(() => {
      for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
      child.emit('close', code, null);
    });
  };
  return child;
}

async function newRunner(makeChild) {
  const dir = await mkdtemp(join(tmpdir(), 'runner-'));
  const store = createRunStore(dir);
  const spawn = () => makeChild();
  return { runner: createRunner({ spawn, store }), store };
}

test('runs, streams lines, records success', async () => {
  const { runner, store } = await newRunner(() => {
    const c = fakeChild({ code: 0 });
    c._run(['PLAY [x]', 'ok: [host]']);
    return c;
  });
  const seen = [];
  runner.on('line', (m) => seen.push(m.line));
  const statusP = once(runner, 'status');
  const run = await runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: ['all', '-m', 'ping'] });
  const [status] = await statusP;
  assert.equal(status.runId, run.id);
  assert.equal(status.status, 'success');
  assert.deepEqual(seen, ['PLAY [x]', 'ok: [host]']);
  assert.match(await store.readLog(run.id), /ok: \[host\]/);
  assert.equal((await store.list())[0].status, 'success');
});

test('rejects a second run of the same target', async () => {
  // child that never closes on its own
  const { runner } = await newRunner(() => fakeChild());
  await runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: [] });
  await assert.rejects(
    runner.start({ type: 'adhoc', target: 'all', cmd: 'ansible', args: [] }),
    /already running/);
});

test('cancel kills the run and records cancelled', async () => {
  const { runner, store } = await newRunner(() => fakeChild());
  const statusP = once(runner, 'status');
  const run = await runner.start({ type: 'adhoc', target: 'x', cmd: 'ansible', args: [] });
  assert.equal(runner.cancel(run.id), true);
  const [status] = await statusP;
  assert.equal(status.status, 'cancelled');
  assert.equal((await store.list())[0].status, 'cancelled');
});

test('synchronous spawn throw releases the target', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runner-'));
  const store = createRunStore(dir);
  let calls = 0;
  const spawn = () => {
    calls++;
    if (calls === 1) throw new Error('boom');
    const c = fakeChild({ code: 0 }); c._run(['ok']); return c;
  };
  const runner = createRunner({ spawn, store });
  await assert.rejects(runner.start({ type: 'adhoc', target: 't', cmd: 'ansible', args: [] }), /boom/);
  // target released -> second start of same target proceeds (does not throw 'already running')
  const run = await runner.start({ type: 'adhoc', target: 't', cmd: 'ansible', args: [] });
  assert.ok(run.id);
});
