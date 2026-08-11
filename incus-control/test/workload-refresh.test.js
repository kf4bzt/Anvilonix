import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Bug 1: the workload/dashboard view switch did a blanket un-hide of every <main> child,
// revealing #dashboard-loading (three .skeleton-row divs) as "ghost rows" above the table.
test('view switch keeps the loading skeleton hidden (no ghost rows)', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /el\.id === 'operations-center' \|\| el\.id === 'dashboard-loading'/);
  // and there must be no un-guarded blanket toggle left that only excludes operations-center
  assert.doesNotMatch(js, /toggle\('hidden', el\.id === 'operations-center'\)/);
});

// Bug 2: the 10s poll rebuilt the whole <tbody> (innerHTML='') and flashed the skeleton,
// so every row visibly refreshed. It should now reconcile rows in place.
test('instance list refreshes rows in place, not by full rebuild', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /function updateInstanceRow\(/);            // in-place cell updater
  assert.match(js, /tbody\.insertBefore\(tr, ref\)/);          // minimal reorder/insert
  assert.match(js, /api\('GET', `\/api\/servers\/\$\{currentServer\}\/dashboard`\)/); // one coherent dashboard snapshot per refresh
  assert.match(js, /if \(dashboardRefreshInFlight\) return/); // slow refreshes cannot overlap
  assert.match(js, /const current = \(\) => currentInstances\.find/); // handlers read fresh data
});
