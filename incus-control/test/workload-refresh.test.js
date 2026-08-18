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
  assert.match(js, /async function loadDashboardSnapshot\(/);  // one envelope replaces the old request fan-out
  assert.match(js, /const current = \(\) => currentInstances\.find/); // handlers read fresh data
});

test('dashboard snapshot applies state once and coordinates one render', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('async function loadDashboardSnapshot(');
  const end = js.indexOf('\n}\n', start) + 2;
  const loader = js.slice(start, end);

  assert.match(loader, /\/dashboard-snapshot/);
  assert.match(loader, /const requestedServer = currentServer/);
  assert.match(loader, /if \(currentServer !== requestedServer\)/);
  assert.match(loader, /return snapshot\.generatedAt/);
  assert.match(loader, /currentInstances = snapshot\.instances/);
  assert.match(loader, /confidenceData = snapshot\.confidence/);
  assert.match(loader, /snapshot\.recovery/);
  assert.equal((loader.match(/renderDashboardSnapshot\(\)/g) || []).length, 1);
  assert.doesNotMatch(loader, /loadGlobalRecoveryCenter\(/);
});

test('manual dashboard refresh forces snapshot regeneration', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /refresh-instances[^\n]+dashboardPoller\.poke\(\{ force: true \}\)/);
  assert.match(js, /today-focus-refresh[^\n]+dashboardPoller\.poke\(\{ force: true \}\)/);
});
