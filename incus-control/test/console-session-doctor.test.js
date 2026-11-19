import test from 'node:test';
import assert from 'node:assert/strict';
import { createConsoleSessionRegistry, consoleProbeCommand } from '../lib/consoleSessionRegistry.js';

const nonce = 'ab'.repeat(16);
test('session leases allow normal consoles but protect exclusive probes and release idempotently', () => {
  const sessions = createConsoleSessionRegistry();
  const a = sessions.acquire('s', 'vm'), b = sessions.acquire('s', 'vm');
  assert.equal(sessions.acquire('s', 'vm', true), null);
  a(); a(); assert.equal(sessions.busy('s', 'vm'), true);
  b(); const probe = sessions.acquire('s', 'vm', true);
  assert.equal(sessions.acquire('s', 'vm'), null);
  assert.equal(sessions.acquire('s', 'vm', true), null);
  probe(); assert.equal(sessions.busy('s', 'vm'), false);
});

test('probe script accepts only a server nonce and performs fixed terminal operations', () => {
  const command = consoleProbeCommand(nonce);
  assert.deepEqual(command.slice(0, 2), ['/bin/sh', '-c']);
  assert.match(command[2], /stty size/);
  assert.match(command[2], /1 2 3/);
  assert.throws(() => consoleProbeCommand('$(arbitrary-command)'), /invalid diagnostic nonce/);
});

