import test from 'node:test';
import assert from 'node:assert/strict';
import {actionLabel, controlEvents, alertEvents, backupEvents, collectActivity} from '../lib/activity.js';
import {filterEvents} from '../public/workspace/activity-ui.js';

test('Control audit actions read as sentences, with Jarvis and GitOps marked', () => {
  assert.equal(actionLabel('auth.login'), 'Signed in');
  assert.equal(actionLabel('instance.config.viaJarvis'), 'Changed instance configuration (Jarvis)');
  assert.equal(actionLabel('instance.config.autoGitOps'), 'Changed instance configuration (GitOps, automatic)');
  assert.equal(actionLabel('resource.storage-pools.create.viaGitOps'), 'Created a storage pool (GitOps)');
  assert.equal(actionLabel('push.device.save'), 'Turned on push notifications on a device');
  assert.equal(actionLabel('POST /api/something'), 'Other change');
  const [a, b] = controlEvents([
    {timestamp: '2026-11-24T10:00:00Z', username: 'token:Weekly report', action: 'notification.send', outcome: 'success', status: 200},
    {timestamp: '2026-11-24T09:00:00Z', username: 'alice', action: 'POST /api/other', outcome: 'failure', status: 403, serverId: 'lab'},
    {timestamp: 'nonsense', username: 'x', action: 'auth.login'},
  ]).concat([]);
  assert.deepEqual([a.actor, a.action, a.outcome, a.detail], ['API token Weekly report', 'Sent a notification', 'success', null]);
  assert.deepEqual([b.actor, b.action, b.outcome, b.detail, b.serverId], ['alice', 'Other change', 'failure', 'Refused (HTTP 403)', 'lab']);
  assert.equal(controlEvents([{timestamp: 'nonsense'}]).length, 0, 'an event without a valid time is dropped');
});

test('alert history and Backups activity are normalized; severity sets the outcome', () => {
  const [raised, cleared] = alertEvents([{at: '2026-11-24T10:00:00Z', state: 'firing', severity: 'critical', title: 'Service down: Gitea', message: 'HTTP 502', source: 'monitoring'}, {at: '2026-11-24T11:00:00Z', state: 'resolved', severity: 'critical', title: 'Server unreachable: lab'}]);
  assert.deepEqual([raised.actor, raised.action, raised.outcome, raised.subject, raised.detail], ['Monitoring', 'Alert raised', 'failure', 'Service down: Gitea', 'HTTP 502']);
  assert.deepEqual([cleared.actor, cleared.action, cleared.outcome], ['Incus Control', 'Alert resolved', 'success']);
  const [e] = backupEvents([{at: '2026-11-24T12:00:00Z', actor: 'alice', action: 'Backup run cancelled', subject: 'gitlab', outcome: 'odd', detail: 'checked incus'}]);
  assert.deepEqual([e.source, e.actor, e.action, e.outcome], ['backups', 'alice', 'Backup run cancelled', 'info']);
});

test('the sources are merged newest first, and a source that does not answer is reported', async () => {
  const control = {request: async (p) => (p.startsWith('/api/operations/audit') ? [{timestamp: '2026-11-24T10:00:00Z', username: 'alice', action: 'auth.login', outcome: 'success'}] : {history: [{at: '2026-11-24T12:00:00Z', state: 'firing', severity: 'warning', title: 'Pool 85% full'}]})};
  const backups = {request: async () => ({events: [{at: '2026-11-24T11:00:00Z', actor: 'schedule', action: 'Backup completed', subject: 'gitlab', outcome: 'success'}]})};
  const r = await collectActivity({control, backups});
  assert.deepEqual(r.sources, {control: 'ok', alerts: 'ok', backups: 'ok'});
  assert.deepEqual(r.events.map((e) => e.action), ['Alert raised', 'Backup completed', 'Signed in']);
  const old = await collectActivity({control, backups: {request: async () => { throw Object.assign(new Error('x'), {status: 404}); }}});
  assert.equal(old.sources.backups, 'update');
  const down = await collectActivity({control: {request: async () => { throw new Error('down'); }}, backups: null});
  assert.deepEqual(down.sources, {control: 'unavailable', alerts: 'unavailable', backups: 'unconfigured'});
  assert.deepEqual(down.events, []);
});

test('filters: source, person, problems only and text search', () => {
  const events = [
    {source: 'control', actor: 'alice', action: 'Signed in', outcome: 'success'},
    {source: 'backups', actor: 'schedule', action: 'Backup failed', subject: 'gitlab', outcome: 'failure', detail: 'exceeds its reviewed bound'},
    {source: 'alerts', actor: 'Monitoring', action: 'Alert raised', subject: 'Pool 85% full', outcome: 'warning'},
  ];
  assert.equal(filterEvents(events).length, 3);
  assert.deepEqual(filterEvents(events, {source: 'backups'}).map((e) => e.actor), ['schedule']);
  assert.deepEqual(filterEvents(events, {actor: 'alice'}).map((e) => e.action), ['Signed in']);
  assert.deepEqual(filterEvents(events, {problems: true}).map((e) => e.source), ['backups', 'alerts']);
  assert.deepEqual(filterEvents(events, {query: 'REVIEWED bound'}).map((e) => e.subject), ['gitlab']);
});
