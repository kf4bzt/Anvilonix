import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playbookCommand, adhocCommand } from '../lib/command.js';

test('playbookCommand builds args in order with all flags', () => {
  const { cmd, args } = playbookCommand({
    playbookPath: '/p/site.yml', inventoryPath: '/p/hosts', check: true, vaultPasswordFile: '/p/.vault' });
  assert.equal(cmd, 'ansible-playbook');
  assert.deepEqual(args, ['-i', '/p/hosts', '--check', '--vault-password-file', '/p/.vault', '/p/site.yml']);
});

test('playbookCommand minimal', () => {
  assert.deepEqual(playbookCommand({ playbookPath: '/p/site.yml' }).args, ['/p/site.yml']);
});

test('adhocCommand keeps args as a single element (no shell injection)', () => {
  const { cmd, args } = adhocCommand({ pattern: 'all', module: 'shell', args: 'rm -rf / && echo hi' });
  assert.equal(cmd, 'ansible');
  // The whole module-arg string is ONE element — never split into a command line.
  assert.deepEqual(args, ['all', '-m', 'shell', '-a', 'rm -rf / && echo hi']);
});

test('adhocCommand with inventory + check', () => {
  assert.deepEqual(
    adhocCommand({ pattern: 'web', module: 'ping', inventoryPath: '/p/hosts', check: true }).args,
    ['web', '-m', 'ping', '-i', '/p/hosts', '--check']);
});

test('missing required fields throw', () => {
  assert.throws(() => playbookCommand({}), /playbookPath/);
  assert.throws(() => adhocCommand({}), /pattern/);
});
