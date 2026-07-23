import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExecRequest } from '../lib/incusExec.js';

test('buildExecRequest produces the interactive exec body', () => {
  const r = buildExecRequest({ command: ['sh', '-c', 'exec bash || exec sh'] });
  assert.deepEqual(r, {
    command: ['sh', '-c', 'exec bash || exec sh'],
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width: 80,
    height: 24,
  });
});

test('buildExecRequest honors explicit size', () => {
  const r = buildExecRequest({ command: ['sh'], width: 120, height: 40 });
  assert.equal(r.width, 120);
  assert.equal(r.height, 40);
});
