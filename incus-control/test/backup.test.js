import test from 'node:test';
import assert from 'node:assert/strict';
import { backupName, isValidBackupName, backupFileName, normalizeBackup, buildBackupSpec } from '../lib/backup.js';

test('backupName is a valid, timestamped, unique-ish name', () => {
  const n = backupName(Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(n, 'backup-20260102-030405');
  assert.ok(isValidBackupName(n));
});

test('isValidBackupName rejects garbage and path tricks', () => {
  assert.equal(isValidBackupName('backup-1'), true);
  assert.equal(isValidBackupName('../etc'), false);
  assert.equal(isValidBackupName('has space'), false);
  assert.equal(isValidBackupName(''), false);
});

test('backupFileName sanitizes and adds tar.gz', () => {
  assert.equal(backupFileName('web-01', 'backup-1'), 'web-01-backup-1.tar.gz');
  assert.equal(backupFileName('a/b', 'x y'), 'a_b-x_y.tar.gz');
});

test('normalizeBackup maps fields and drops zero timestamps', () => {
  const b = normalizeBackup({ name: 'backup-1', created_at: '2026-01-02T03:04:05Z', expires_at: '0001-01-01T00:00:00Z', instance_only: true, optimized_storage: true });
  assert.deepEqual(b, { name: 'backup-1', createdAt: '2026-01-02T03:04:05Z', expiresAt: '', instanceOnly: true, optimizedStorage: true });
});

test('buildBackupSpec sets safe defaults and optional expiry', () => {
  const s = buildBackupSpec({ name: 'backup-1' });
  assert.equal(s.name, 'backup-1');
  assert.equal(s.optimized_storage, true);
  assert.equal(s.compression_algorithm, 'gzip');
  assert.equal(s.instance_only, false);
  assert.ok(!('expires_at' in s));
  assert.equal(buildBackupSpec({ name: 'b', expiresAt: '2026-02-01T00:00:00Z' }).expires_at, '2026-02-01T00:00:00Z');
});
