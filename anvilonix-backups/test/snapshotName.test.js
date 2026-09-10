import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotName, isValidSnapshotName, snapshotCreatedAtFromName } from '../lib/snapshotName.js';

test('snapshotName produces a snap-YYYYMMDD-HHMMSS name in UTC', () => {
  const epoch = Date.UTC(2026, 8, 4, 14, 56, 25);
  assert.equal(snapshotName(epoch), 'snap-20260904-145625');
});

test('isValidSnapshotName accepts the generated shape and rejects path-unsafe input', () => {
  assert.ok(isValidSnapshotName('snap-20260904-145625'));
  assert.equal(isValidSnapshotName('../etc/passwd'), false);
  assert.equal(isValidSnapshotName(''), false);
  assert.equal(isValidSnapshotName(undefined), false);
});

test('snapshotCreatedAtFromName parses the timestamp back out, and round-trips with snapshotName()', () => {
  assert.equal(snapshotCreatedAtFromName('snap-20260904-145625'), '2026-09-04T14:56:25.000Z');
  assert.equal(snapshotCreatedAtFromName('not-a-snapshot'), null);
  const epoch = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(snapshotCreatedAtFromName(snapshotName(epoch)), new Date(epoch).toISOString());
});
