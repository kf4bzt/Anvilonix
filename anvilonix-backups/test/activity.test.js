import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { backupActivity } from '../lib/activity.js';
import { makeApp } from './_agent.js';

test('runs, cancels, schedule changes, lock releases and recoveries become one timeline, newest first', () => {
  const events = backupActivity({
    runs: [
      { sourceId: 's', instance: 'gitlab', origin: 'schedule', status: 'success', startedAt: '2026-11-24T08:00:00Z', finishedAt: '2026-11-24T08:30:00Z', error: 'https://user:secret@s3/ never shown' },
      { sourceId: 's', instance: 'gitlab', username: 'alice', status: 'cancelled', startedAt: '2026-11-24T16:56:22Z', finishedAt: '2026-11-24T21:00:00Z', safetyReason: 'Cancelled by alice.', cancellation: { at: '2026-11-24T21:00:00Z', username: 'alice', note: 'Incus restarted on lab04' } },
      { sourceId: 's', instance: 'web', origin: 'control', status: 'failed', startedAt: '2026-11-23T08:00:00Z', safetyReason: 'Export stopped: Streaming archive exceeds its reviewed bound (24 GiB).' },
      { sourceId: 's', instance: 'db', resourceKind: 'postgresql-database', resource: { database: 'app' }, status: 'running', startedAt: '2026-11-22T08:00:00Z' },
    ],
    scheduleAudit: [{ at: '2026-11-24T19:00:00Z', username: 'alice', sourceId: 's', instance: 'gitlab', before: { enabled: true }, result: { schedule: { enabled: true } } }, { at: '2026-11-20T10:00:00Z', username: 'bob', sourceId: 's', instance: 'wiki', before: null, result: { schedule: { enabled: true } } }],
    releases: [{ releasedAt: '2026-11-24T20:00:00Z', username: 'alice', instance: 'gitlab', sourceId: 's', note: 'checked incus' }],
    restores: [{ startedAt: '2026-11-21T10:00:00Z', finishedAt: '2026-11-21T10:10:00Z', username: 'bob', status: 'success', instance: 'web', restoreAs: 'web-restored', sourceId: 's', reviews: [{ at: '2026-11-21T11:00:00Z', username: 'bob', note: 'boots fine' }] }],
  });
  assert.deepEqual(events.map((e) => [e.actor, e.action, e.subject, e.outcome]), [
    ['alice', 'Backup run cancelled', 'gitlab', 'info'],
    ['alice', 'Backup queue lock released', 'gitlab', 'info'],
    ['alice', 'Backup schedule changed', 'gitlab', 'info'],
    ['schedule', 'Backup completed', 'gitlab', 'success'],
    ['Incus Control', 'Backup failed', 'web', 'failure'],
    ['unknown', 'Database export running', 'db/app', 'info'],
    ['bob', 'Recovery job reviewed', 'web-restored', 'info'],
    ['bob', 'Recovery imported', 'web → web-restored', 'success'],
    ['bob', 'Backup schedule added', 'wiki', 'info'],
  ]);
  assert.equal(events[0].detail, 'Incus restarted on lab04');
  assert.match(events[4].detail, /exceeds its reviewed bound/);
  assert.equal(JSON.stringify(events).includes('secret'), false, 'raw errors are never included');
});

test('GET /api/status/activity needs the status token', async () => {
  const { app } = await makeApp({ anvilonixStatusToken: 'tok' });
  await request(app).get('/api/status/activity').expect(401);
  const r = await request(app).get('/api/status/activity').set('authorization', 'Bearer tok').expect(200);
  assert.deepEqual(r.body, { schemaVersion: 1, events: [] });
});
