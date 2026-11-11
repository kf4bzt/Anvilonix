import test from 'node:test';
import assert from 'node:assert/strict';
import { createConsoleSession } from '../lib/consoleSession.js';
const exec = { method: 'POST', path: '/1.0/instances/vm/exec', body: { command: ['sh'] } };
const success = { statusCode: 202, json: { type: 'async' } };

test('auto keeps a working guest shell', async () => {
  const calls = [];
  const session = createConsoleSession({ name: 'vm', mode: 'auto', request: async options => { calls.push(options); return success; } });
  assert.equal(await session.request(exec), success);
  assert.equal(calls.length, 1);
  assert.equal(session.mode, 'shell');
  assert.equal(session.fallback, false);
});

for (const failure of ['throw', 'error']) {
  test(`auto falls back to native serial when guest exec returns ${failure}`, async () => {
    const calls = [];
    const session = createConsoleSession({ name: 'vm/name', mode: 'auto', request: async options => {
      calls.push(options);
      if (calls.length === 1) {
        if (failure === 'throw') throw new Error('VM agent unavailable');
        return { statusCode: 500, json: { type: 'error', error: 'VM agent unavailable' } };
      }
      return success;
    } });
    assert.equal(await session.request(exec), success);
    assert.equal(session.mode, 'serial');
    assert.equal(session.fallback, true);
    assert.deepEqual(calls[1], { method: 'POST', path: '/1.0/instances/vm%2Fname/console', body: { width: 80, height: 24, type: 'console' } });
  });
}

test('explicit serial mode starts without a guest exec request', async () => {
  const session = createConsoleSession({ name: 'vm', mode: 'serial', request: async () => success });
  assert.equal(session.startPath, '/1.0/instances/vm/console');
  assert.equal(session.startBody.type, 'console');
  assert.equal(session.mode, 'serial');
});

test('explicit shell mode preserves the real failure for display', async () => {
  const session = createConsoleSession({ name: 'vm', mode: 'shell', request: async () => { throw new Error('agent unavailable'); } });
  await assert.rejects(session.request(exec), /agent unavailable/);
  assert.equal(session.mode, 'shell');
});
