import test from 'node:test';
import assert from 'node:assert/strict';
import { protectionUI } from '../public/workspace/protection-ui.js';

test('backup history offers Review interruption only for interrupted runs with a matched source', () => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const run = (o) => ({ id: 'r', instance: 'i', sourceName: 's', status: 'running', interrupted: false, serverId: 'lab', destination: { mode: 's3' }, pairedComponents: [], ...o });
  const data = { historyAvailable: true, diagnosticsAvailable: true, runs: [run({ id: 'stale-1', interrupted: true }), run({ id: 'live-1' }), run({ id: 'unmatched-1', interrupted: true, serverId: null })], coverage: [], schedules: [], recoveryPoints: [], restores: [], sources: [], targets: [] };
  const html = protectionUI({ snapshot: { backups: { data, status: 'connected' }, fleet: { status: 'connected' }, kubernetesProtection: null }, heading: () => '', panel: (a, b, c) => c, metric: () => '', bytes: () => '', stamp: String, pill: (v) => v, esc, empty: () => '', source: () => '', appLink: () => '', table: (h, rows) => rows.join('') });
  assert.deepEqual(html.match(/data-review-run="[^"]+"/g), ['data-review-run="stale-1"']);
});
