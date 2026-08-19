import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('fleet overview view is wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-fleet"/);
  assert.match(html, /id="fleet-view"/);
  assert.match(js, /function showFleet\(/);
  assert.match(js, /function loadFleet\(/);
  assert.match(js, /\/api\/overview/);
  assert.match(js, /nav-fleet'\)\.addEventListener\('click', \(\) => showFleet\(\)\)/);
  // #fleet-view must be excluded from the dashboard/workload blanket un-hide
  assert.match(js, /el\.id === 'operations-center' \|\| el\.id === 'dashboard-loading' \|\| el\.id === 'fleet-view'/);
  // Fleet-wide hardware capacity card (memory/storage used-of-total, CPU capacity)
  assert.match(js, /function fleetCapacityCardHtml\(/);
  assert.match(js, /fleet-capacity-card/);
  // Fleet-wide health card (active alerts, average confidence, outdated servers)
  assert.match(js, /function fleetHealthCardHtml\(/);
  assert.match(js, /fleet-health-card/);
});
