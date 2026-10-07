import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('Updates nav button exists and is not admin-only (GET /api/updates has no role gate)', () => {
  assert.match(html, /id="nav-updates"/);
  const navLine = html.split('\n').find((l) => l.includes('id="nav-updates"'));
  assert.doesNotMatch(navLine, /admin-only/);
});

test('Updates center is registered and reachable without selecting a server first, like Audit', () => {
  assert.match(js, /updates: \{ title:/);
  assert.match(js, /kind !== 'audit' && kind !== 'updates'/);
  assert.match(js, /async function loadUpdatesCenter/);
  assert.match(js, /await loadUpdatesCenter\(\)/);
  assert.match(js, /\/api\/updates/);
});

test('Updates nav is wired to openCenter', () => {
  assert.match(js, /nav-updates.*openCenter\('updates'\)/);
});

test('loadUpdatesCenter renders image-freshness data and no longer shows the Phase-2 placeholder', () => {
  assert.match(js, /images outdated/i);
  assert.doesNotMatch(js, /Image freshness and guest package updates will appear here in a later update\./);
  // still mentions the still-unbuilt Phase 3 signal so users aren't misled about what's covered
  assert.match(js, /guest package/i);
});

test('instance drawer has a freshness badge populated from the Updates-center cache, without making openInstanceDrawer async', () => {
  assert.match(html, /id="drawer-image-freshness"/);
  assert.match(js, /imageFreshnessCache: \{\}/);
  assert.match(js, /function openInstanceDrawer\(inst\) \{/); // still synchronous — no "async" prefix
  assert.match(js, /drawer-image-freshness/);
});

test('loadUpdatesCenter renders guest-update data and the epic\'s last placeholder is gone', () => {
  assert.match(js, /pending updates/i);
  assert.doesNotMatch(js, /Guest package update counts will appear here in a later update\./);
});

test('instance drawer has a "Check now" control wired to the on-demand re-check route', () => {
  assert.match(js, /check-updates/);
  assert.match(html, /check.*now/i);
});

test('Updates center has a "Rescan now" control wired to the on-demand rescan route, gated to operator/admin', () => {
  assert.match(js, /id="updates-rescan"/);
  assert.match(js, /\/api\/updates\/rescan/);
  assert.match(js, /\['operator', 'admin'\]\.includes\(document\.body\.dataset\.role\)/);
});
