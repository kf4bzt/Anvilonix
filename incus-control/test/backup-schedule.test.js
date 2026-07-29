import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, nextDue, dueSchedules } from '../lib/backupSchedule.js';

test('parseSchedule normalizes, clamps, and defaults', () => {
  const s = parseSchedule({ enabled: true, kind: 'weekly', hour: 40, minute: -1, weekday: 3, keepLast: '5', keepDays: 9999, targetId: 't1' });
  assert.equal(s.enabled, true);
  assert.equal(s.kind, 'weekly');
  assert.equal(s.hour, 23);   // clamped
  assert.equal(s.minute, 0);  // clamped
  assert.equal(s.weekday, 3);
  assert.deepEqual(s.retention, { keepLast: 5, keepDays: 3650 });
  assert.equal(s.targetId, 't1');
  assert.equal(parseSchedule({}).kind, 'daily'); // default
});

test('nextDue: daily rolls to tomorrow when time has passed', () => {
  const from = Date.UTC(2026, 0, 2, 10, 0, 0); // 10:00 UTC
  assert.equal(nextDue({ kind: 'daily', hour: 9, minute: 0 }, from), Date.UTC(2026, 0, 3, 9, 0, 0));
  assert.equal(nextDue({ kind: 'daily', hour: 11, minute: 0 }, from), Date.UTC(2026, 0, 2, 11, 0, 0));
});

test('nextDue: hourly picks the next matching minute', () => {
  const from = Date.UTC(2026, 0, 2, 10, 30, 0);
  assert.equal(nextDue({ kind: 'hourly', minute: 45 }, from), Date.UTC(2026, 0, 2, 10, 45, 0));
  assert.equal(nextDue({ kind: 'hourly', minute: 15 }, from), Date.UTC(2026, 0, 2, 11, 15, 0));
});

test('nextDue: weekly finds the next weekday occurrence', () => {
  const fri = Date.UTC(2026, 0, 2, 12, 0, 0); // 2026-01-02 is a Friday (getUTCDay 5)
  assert.equal(nextDue({ kind: 'weekly', weekday: 1, hour: 3, minute: 0 }, fri), Date.UTC(2026, 0, 5, 3, 0, 0));
});

test('dueSchedules returns enabled entries whose nextDueAt has passed', () => {
  const now = 1000;
  const map = {
    ['a web']: { enabled: true, nextDueAt: 900 },
    ['a db']: { enabled: true, nextDueAt: 1100 },
    ['a off']: { enabled: false, nextDueAt: 100 },
  };
  const due = dueSchedules(map, now);
  assert.deepEqual(due.map((d) => d.instance), ['web']);
  assert.equal(due[0].serverId, 'a');
});
