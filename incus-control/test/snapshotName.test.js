import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotName } from '../lib/snapshotName.js';
import { isValidSnapshotName } from '../lib/snapshot.js';

test('snapshotName produces a valid, timestamped, deterministic-given-input name', () => {
  const n = snapshotName(Date.UTC(2026, 0, 2, 3, 4, 5));
  assert.equal(n, 'snapshot-20260102-030405');
  assert.ok(isValidSnapshotName(n));
});

test('snapshotName defaults to Date.now() when called with no argument', () => {
  const before = Date.now();
  const n = snapshotName();
  const after = Date.now();
  assert.match(n, /^snapshot-\d{8}-\d{6}$/);
  // Sanity: the name's embedded timestamp falls within [before, after].
  const embedded = n.match(/^snapshot-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  const asEpoch = Date.UTC(Number(embedded[1]), Number(embedded[2]) - 1, Number(embedded[3]), Number(embedded[4]), Number(embedded[5]), Number(embedded[6]));
  assert.ok(asEpoch >= before - 1000 && asEpoch <= after + 1000);
});
