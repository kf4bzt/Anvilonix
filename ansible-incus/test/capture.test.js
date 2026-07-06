import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { captureCommand } from '../lib/capture.js';

function fakeChild({ code = 0, out = '', err = '' } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.stdin = { write() {}, end() {} };
  queueMicrotask(() => {
    if (out) c.stdout.emit('data', Buffer.from(out));
    if (err) c.stderr.emit('data', Buffer.from(err));
    c.emit('close', code);
  });
  return c;
}

test('captures stdout/stderr and exit code', async () => {
  const spawn = () => fakeChild({ code: 2, out: 'hello', err: 'oops' });
  const res = await captureCommand('x', ['a'], { spawn });
  assert.deepEqual(res, { code: 2, stdout: 'hello', stderr: 'oops' });
});

test('rejects when the child errors', async () => {
  const spawn = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    queueMicrotask(() => c.emit('error', new Error('ENOENT'))); return c; };
  await assert.rejects(captureCommand('nope', [], { spawn }), /ENOENT/);
});

test('writes input to stdin when provided', async () => {
  let written = '';
  const spawn = () => { const c = fakeChild({ code: 0 }); c.stdin = { write: (s) => { written += s; }, end() {} }; return c; };
  await captureCommand('x', [], { spawn, input: 'payload' });
  assert.equal(written, 'payload');
});
