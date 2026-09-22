import test from 'node:test';
import assert from 'node:assert/strict';
import { protectionFor } from '../lib/protection.js';
import { ensurePolicySchedules } from '../lib/policySync.js';
import { buildBackupSpec } from '../lib/backup.js';

const now = Date.parse('2026-09-22T12:00:00Z');

test('an instance with no successful backup needs attention', () => {
  const row = protectionFor({ schedule: { enabled: true, kind: 'daily' }, runs: [], now });
  assert.equal(row.attention, true);
  assert.equal(row.lastSuccessAt, '');
});

test('a daily backup from yesterday is still fresh, and a failed off-site copy needs attention', () => {
  const fresh = protectionFor({
    schedule: { enabled: true, kind: 'daily', portable: true },
    runs: [{ status: 'success', finishedAt: '2026-09-22T03:00:00Z', remoteStatus: 'success' }],
    now,
  });
  assert.equal(fresh.attention, false);
  assert.equal(fresh.scheduleLabel, 'daily');
  assert.equal(fresh.portable, true);
  assert.equal(fresh.offsite, 'success');

  const copied = protectionFor({
    schedule: { enabled: true, kind: 'daily' },
    runs: [{ status: 'success', finishedAt: '2026-09-22T03:00:00Z', remoteStatus: 'failed' }],
    now,
  });
  assert.equal(copied.attention, true);
  assert.equal(copied.offsite, 'failed');
});

test('a cluster policy covers new instances and leaves a per-instance schedule alone', async () => {
  const schedules = {};
  const store = {
    async getSchedule(_sourceId, instance) { return schedules[instance] || null; },
    async setSchedule(_sourceId, instance, entry) { schedules[instance] = entry; return entry; },
  };
  schedules.forgejo = { origin: 'instance', enabled: true, kind: 'hourly' };
  const policy = { enabled: true, kind: 'daily', hour: 3, minute: 0, portable: true, retention: { keepLast: 7, keepDays: 0 } };
  await ensurePolicySchedules(store, 'src', policy, ['forgejo', 'web'], now);
  assert.equal(schedules.forgejo.kind, 'hourly');
  assert.equal(schedules.web.origin, 'policy');
  assert.equal(schedules.web.portable, true);
  assert.equal(schedules.web.enabled, true);
});

test('a portable backup turns optimized storage off', () => {
  assert.equal(buildBackupSpec({ name: 'b', optimizedStorage: false }).optimized_storage, false);
  assert.equal(buildBackupSpec({ name: 'b' }).optimized_storage, true);
});
