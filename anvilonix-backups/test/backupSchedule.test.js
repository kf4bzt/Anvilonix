import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, nextDue, dueSchedules } from '../lib/backupSchedule.js';

test('parseSchedule clamps fields and defaults kind to daily', () => {
  const s = parseSchedule({ enabled: true, kind: 'bogus', hour: 99, minute: -5, keepLast: 3, keepDays: 7 });
  assert.equal(s.kind, 'daily');
  assert.equal(s.hour, 23); // clamped to max
  assert.equal(s.minute, 0); // clamped to min
  assert.deepEqual(s.retention, { keepLast: 3, keepDays: 7 });
  assert.equal(s.targetId, null);
});

test('parseSchedule carries an optional targetId (local-only when omitted)', () => {
  assert.equal(parseSchedule({}).targetId, null);
  assert.equal(parseSchedule({ targetId: 'target-1' }).targetId, 'target-1');
  assert.equal(parseSchedule({ targetId: '' }).targetId, null);
});

test('nextDue: hourly rolls to the next hour once the minute has passed', () => {
  const s = parseSchedule({ enabled: true, kind: 'hourly', minute: 30 });
  const from = Date.UTC(2026, 0, 1, 10, 45); // 10:45, past :30
  assert.equal(nextDue(s, from), Date.UTC(2026, 0, 1, 11, 30));
});

test('nextDue: daily rolls to tomorrow once today\'s time has passed', () => {
  const s = parseSchedule({ enabled: true, kind: 'daily', hour: 2, minute: 0 });
  const from = Date.UTC(2026, 0, 1, 5, 0);
  assert.equal(nextDue(s, from), Date.UTC(2026, 0, 2, 2, 0));
});

test('nextDue: weekly picks the next matching weekday', () => {
  const s = parseSchedule({ enabled: true, kind: 'weekly', weekday: 3, hour: 4, minute: 0 }); // Wednesday
  const from = Date.UTC(2026, 0, 1, 0, 0); // Thursday 2026-01-01
  const due = new Date(nextDue(s, from));
  assert.equal(due.getUTCDay(), 3);
  assert.ok(due.getTime() > from);
});

test('dueSchedules returns only enabled entries whose nextDueAt has arrived, split by key', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0);
  const schedules = {
    'src-1 web-01': { enabled: true, nextDueAt: now - 1000 },
    'src-1 web-02': { enabled: true, nextDueAt: now + 1000 },
    'src-2 db-01': { enabled: false, nextDueAt: now - 1000 },
  };
  const due = dueSchedules(schedules, now);
  assert.deepEqual(due.map((d) => `${d.sourceId} ${d.instance}`), ['src-1 web-01']);
});

test('parseSchedule: S3-only coverage defaults to full and accepts system disk only', () => {
  const base = { enabled: true, destinationMode: 's3', targetId: 't1' };
  assert.equal(parseSchedule(base).scope, 'full');
  assert.equal(parseSchedule({ ...base, scope: 'full' }).scope, 'full');
  assert.equal(parseSchedule({ ...base, scope: 'system' }).scope, 'system');
});

test('parseSchedule: system disk only is S3-only, unpaired and validated', () => {
  const base = { enabled: true, destinationMode: 's3', targetId: 't1' };
  assert.throws(() => parseSchedule({ ...base, scope: 'everything' }), /Invalid backup coverage/);
  assert.throws(() => parseSchedule({ enabled: true, destinationMode: 'local', scope: 'system' }), /requires S3 only/);
  assert.throws(() => parseSchedule({ ...base, scope: 'system', pairIndependentData: true, dataArchiveLimitGiB: 10 }), /already export the system disk/);
  assert.equal(parseSchedule({ enabled: true, destinationMode: 'local' }).scope, undefined);
});
