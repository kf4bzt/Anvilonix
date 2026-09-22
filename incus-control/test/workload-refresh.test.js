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
  assert.match(loader, /const request = dashboardState\.beginRequest\(\)/);
  assert.match(loader, /const requestedServer = request\.serverId/);
  assert.match(loader, /dashboardState\.applySnapshot\(request, snapshot\)/);
  assert.match(loader, /return snapshot\.generatedAt/);
  assert.match(loader, /applyDashboardState\(dashboardState\.current\(\)\)/);
  assert.equal((loader.match(/renderDashboardSnapshot\(\)/g) || []).length, 2);
  assert.doesNotMatch(loader, /loadGlobalRecoveryCenter\(/);
});

test('manual dashboard refresh forces snapshot regeneration', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /refresh-instances[^\n]+dashboardPoller\.poke\(\{ force: true \}\)/);
  assert.match(js, /today-focus-refresh[^\n]+dashboardPoller\.poke\(\{ force: true \}\)/);

  const start = js.indexOf('async function refreshOperationsCenter()');
  const end = js.indexOf('\n}', start) + 2;
  const operationsRefresh = js.slice(start, end);
  assert.match(operationsRefresh, /await dashboardPoller\.poke\(\{ force: true \}\)/);
  assert.doesNotMatch(operationsRefresh, /loadDashboardSnapshot\(/);
});

test('post-mutation dashboard refreshes no longer use the legacy instance loader', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.doesNotMatch(js, /function loadInstances\(/);
  assert.doesNotMatch(js, /await loadInstances\(\)/);
  assert.doesNotMatch(js, /function loadConfidence\(/);
  assert.doesNotMatch(js, /await loadConfidence\(\)/);
  for (const functionName of ['applyBulk', 'act', 'del', 'addPort', 'removePort', 'saveProfiles', 'saveConfig', 'addNic', 'removeNic', 'doMove']) {
    const start = js.indexOf(`function ${functionName}(`);
    assert.notEqual(start, -1, `${functionName} must exist`);
    const nextDeclaration = /\n(?:async )?function /.exec(js.slice(start + 1));
    const end = nextDeclaration ? start + 1 + nextDeclaration.index : js.length;
    const body = js.slice(start, end);
    assert.match(body, /dashboardPoller\.poke\(\{ force: true \}\)/, `${functionName} must force the shared dashboard snapshot poller`);
  }
});

test('app routes server switches through the tested dashboard state boundary', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /import \{ createDashboardState \} from ['"]\/dashboardState\.js['"]/);
  assert.match(js, /dashboardState\.selectServer\(serverId\)/);
  assert.match(js, /dashboardState\.beginRequest\(\)/);
  assert.match(js, /dashboardState\.applySnapshot\(request, snapshot\)/);
  assert.match(js, /dashboardState\.applyFailure\(request, error\)/);

  const switchStart = js.indexOf('function switchDashboardServer(');
  const switchEnd = js.indexOf('\n}', switchStart) + 2;
  const serverSwitch = js.slice(switchStart, switchEnd);
  assert.match(serverSwitch, /applyDashboardState\(dashboardState\.selectServer\(serverId\)\)/);
  assert.match(serverSwitch, /resourcesData = \{ networks: \[\], pools: \[\], profiles: \[\] \}/);
  assert.match(serverSwitch, /selectedInstances\.clear\(\)/);
  assert.match(serverSwitch, /renderDashboardSnapshot\(\)/);

  assert.match(js, /if \(pick !== previousServer\) \{\s+switchDashboardServer\(pick\)/);
  assert.match(js, /\$\('#server-select'\)\.addEventListener\('change',[\s\S]+?switchDashboardServer\(e\.target\.value\)/);
  const fleetStart = js.indexOf('async function selectFleetServer(');
  assert.match(js.slice(fleetStart, fleetStart + 300), /switchDashboardServer\(id\)/);
});
