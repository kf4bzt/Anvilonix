import test from 'node:test';
import assert from 'node:assert/strict';
import { backupCreatedAtFromName } from '../lib/backupName.js';
import { backupName } from '../lib/backup.js';

test('parses the timestamp embedded in a backup-YYYYMMDD-HHMMSS name', () => {
  assert.equal(backupCreatedAtFromName('backup-20260904-145625'), '2026-09-04T14:56:25.000Z');
});

test('returns null for anything that is not the expected shape', () => {
  assert.equal(backupCreatedAtFromName('not-a-backup-name'), null);
  assert.equal(backupCreatedAtFromName(''), null);
  assert.equal(backupCreatedAtFromName(undefined), null);
  assert.equal(backupCreatedAtFromName('backup-2026090-145625'), null); // wrong digit count
});

test('round-trips with backupName() (the inverse it is paired with)', () => {
  const epoch = Date.UTC(2026, 0, 2, 3, 4, 5);
  const name = backupName(epoch);
  assert.equal(backupCreatedAtFromName(name), new Date(epoch).toISOString());
});
