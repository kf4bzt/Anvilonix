// incus-control/test/guest-update-probe.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';

test('detectPackageManagerCommand is a shell command that checks apt-get/dnf/apk in order, falling back to NONE', () => {
  const cmd = detectPackageManagerCommand();
  assert.ok(Array.isArray(cmd) && cmd.length === 3 && cmd[0] === 'sh' && cmd[1] === '-c');
  assert.match(cmd[2], /apt-get/);
  assert.match(cmd[2], /dnf/);
  assert.match(cmd[2], /apk/);
  assert.match(cmd[2], /NONE/);
});

test('packageManagerFromDetectOutput identifies apt/dnf/apk from a full path or bare name, and null for NONE', () => {
  assert.equal(packageManagerFromDetectOutput('/usr/bin/apt-get\n'), 'apt');
  assert.equal(packageManagerFromDetectOutput('/usr/bin/dnf\n'), 'dnf');
  assert.equal(packageManagerFromDetectOutput('/sbin/apk\n'), 'apk');
  assert.equal(packageManagerFromDetectOutput('apt-get\n'), 'apt');
  assert.equal(packageManagerFromDetectOutput('NONE\n'), null);
  assert.equal(packageManagerFromDetectOutput(''), null);
});

test('updateCountCommand returns a refresh-then-count command per package manager, or null for unknown', () => {
  assert.match(updateCountCommand('apt')[2], /apt-get update/);
  assert.match(updateCountCommand('apt')[2], /apt-get -s upgrade/);
  assert.match(updateCountCommand('apk')[2], /apk update/);
  assert.match(updateCountCommand('apk')[2], /apk list -u/);
  assert.match(updateCountCommand('dnf')[2], /dnf check-update/);
  assert.equal(updateCountCommand('unknown'), null);
  assert.equal(updateCountCommand(null), null);
});

test('parseUpdateCount parses a bare non-negative integer regardless of surrounding whitespace; unparseable input is null', () => {
  assert.equal(parseUpdateCount('0\n'), 0);
  assert.equal(parseUpdateCount('29\n'), 29);
  assert.equal(parseUpdateCount('  7  '), 7);
  assert.equal(parseUpdateCount(''), null);
  assert.equal(parseUpdateCount('not a number'), null);
  assert.equal(parseUpdateCount('-1'), null); // negative is never valid for a count
});
