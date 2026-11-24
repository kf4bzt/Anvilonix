import test from 'node:test';
import assert from 'node:assert/strict';
import { protectionUI } from '../public/workspace/protection-ui.js';

test('backup history offers Review interruption only for interrupted runs with a matched source', () => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const run = (o) => ({ id: 'r', instance: 'i', sourceName: 's', status: 'running', interrupted: false, serverId: 'lab', destination: { mode: 's3' }, pairedComponents: [], ...o });
  const data = { historyAvailable: true, diagnosticsAvailable: true, runs: [run({ id: 'stale-1', interrupted: true }), run({ id: 'live-1' }), run({ id: 'unmatched-1', interrupted: true, serverId: null })], coverage: [], schedules: [], recoveryPoints: [], restores: [], sources: [], targets: [] };
  const html = protectionUI({ snapshot: { backups: { data, status: 'connected' }, fleet: { status: 'connected' } }, heading: () => '', panel: (a, b, c) => c, metric: () => '', bytes: () => '', stamp: String, pill: (v) => v, esc, empty: () => '', source: () => '', appLink: () => '', table: (h, rows) => rows.join('') });
  assert.deepEqual(html.match(/data-review-run="[^"]+"/g), ['data-review-run="stale-1"']);
});

test('Cancel run is offered for needs-review runs with a matched source when the engine supports it; cancelled runs say who', () => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const run = (o) => ({ id: 'r', instance: 'i', sourceName: 's', status: 'success', interrupted: false, serverId: 'lab', destination: { mode: 's3' }, pairedComponents: [], ...o });
  const runs = [run({ id: 'review-1', status: 'needs-review' }), run({ id: 'stale-1', status: 'needs-review', interrupted: true }), run({ id: 'unmatched-1', status: 'needs-review', serverId: null }), run({ id: 'live-1', status: 'running' }), run({ id: 'failed-1', status: 'failed' }), run({ id: 'gone-1', status: 'cancelled', cancellation: { at: '2026-11-24T10:00:00Z', username: 'alice', lockReleased: true } })];
  const render = (extra) => protectionUI({ snapshot: { backups: { data: { historyAvailable: true, runs, coverage: [], schedules: [], restores: [], sources: [], targets: [], ...extra }, status: 'connected' }, fleet: { status: 'connected' } }, heading: () => '', panel: (a, b, c) => c, metric: () => '', bytes: () => '', stamp: String, pill: (v) => `[${v}]`, esc, empty: () => '', source: () => '', appLink: () => '' });
  assert.deepEqual(render({ cancelRunAvailable: true }).match(/data-cancel-backup-run="[^"]+"/g), ['data-cancel-backup-run="review-1"', 'data-cancel-backup-run="stale-1"']);
  assert.equal(render({}).match(/data-cancel-backup-run/g), null, 'an older engine without the capability shows no button');
  assert.match(render({}), /\[Cancelled\]<small>S3 only<\/small><small>Cancelled 2026-11-24T10:00:00Z by alice · export lock released<\/small>/);
});

test('a scheduled S3 backup shows its size against the transfer limit, and when it will reach it', () => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const schedule = (o) => ({ sourceId: 'src', instance: 'gitlab', sourceName: 's', sourcePresent: true, serverId: 'lab', enabled: true, kind: 'daily', hour: 2, minute: 0, destinationMode: 's3', targetId: null, archiveLimitGiB: 40, pairedVolumes: [], retention: {}, ...o });
  const render = (trends, sched = schedule()) => protectionUI({ snapshot: { backups: { data: { historyAvailable: true, runs: [], coverage: [], schedules: [sched], restores: [], sources: [], targets: [], sizeTrends: trends }, status: 'connected' }, fleet: { status: 'connected' } }, heading: () => '', panel: (a, b, c) => c, metric: () => '', bytes: (b) => `${(b / 1e9).toFixed(1)} GB`, stamp: String, pill: (v, k) => `[${v}|${k}]`, esc, empty: () => '', source: () => '', appLink: () => '' });
  const html = render([{ sourceId: 'src', instance: 'gitlab', limitGiB: 40, latestBytes: 34.4e9, percent: 80.1, growthBytesPerDay: 0.5e9, daysToLimit: 16.9, overLimitAt: null }]);
  assert.match(html, /Transfer limit: 40 GiB<\/small><small data-size-trend>Last archive 34\.4 GB · 80\.1% of the limit · grows 0\.5 GB a day · reaches it in about 16 days<\/small>\[Near its limit\|warn\]/);
  assert.match(render([{ sourceId: 'src', instance: 'gitlab', limitGiB: 40, latestBytes: 10e9, percent: 23, growthBytesPerDay: null, daysToLimit: null, overLimitAt: null }]), /23% of the limit<\/small><\/td>/);
  assert.match(render([{ sourceId: 'src', instance: 'gitlab', limitGiB: 24, latestBytes: null, percent: null, overLimitAt: '2026-11-24T17:26:49Z' }]), /Last run stopped at the limit 2026-11-24T17:26:49Z<\/small>\[Over its limit\|bad\]/);
  assert.equal(render([]).includes('data-size-trend'), false);
});
