import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSnapshot, scheduleFromConfig, buildScheduleConfig, isValidSnapshotName } from '../lib/snapshot.js';

test('normalizeSnapshot maps fields; zero-time expiry → null', () => {
  assert.deepEqual(
    normalizeSnapshot({ name: 'snap0', created_at: '2026-07-23T20:09:51Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' }),
    { name: 'snap0', createdAt: '2026-07-23T20:09:51Z', stateful: false, expiresAt: null },
  );
  assert.equal(normalizeSnapshot({ name: 'x', expires_at: '2026-08-01T00:00:00Z' }).expiresAt, '2026-08-01T00:00:00Z');
});

test('scheduleFromConfig reads snapshots.* keys, defaulting to empty', () => {
  assert.deepEqual(scheduleFromConfig({ 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' }), { schedule: '@daily', expiry: '4w', pattern: 'auto-%d' });
  assert.deepEqual(scheduleFromConfig({}), { schedule: '', expiry: '', pattern: '' });
  assert.deepEqual(scheduleFromConfig(undefined), { schedule: '', expiry: '', pattern: '' });
});

test('buildScheduleConfig emits the three keys; empty schedule clears it', () => {
  assert.deepEqual(buildScheduleConfig({ schedule: '@daily', expiry: '4w', pattern: 'auto-%d' }), { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' });
  assert.deepEqual(buildScheduleConfig({}), { 'snapshots.schedule': '', 'snapshots.expiry': '', 'snapshots.pattern': '' });
});

test('isValidSnapshotName rejects empty, whitespace, slashes, dot-dot', () => {
  assert.equal(isValidSnapshotName('snap0'), true);
  assert.equal(isValidSnapshotName('my-snap.1'), true);
  assert.equal(isValidSnapshotName(''), false);
  assert.equal(isValidSnapshotName('a b'), false);
  assert.equal(isValidSnapshotName('a/b'), false);
  assert.equal(isValidSnapshotName('..'), false);
  assert.equal(isValidSnapshotName('v1#2'), false); // reserved URL chars rejected
  assert.equal(isValidSnapshotName('run?2'), false);
  assert.equal(isValidSnapshotName(5), false);
});
