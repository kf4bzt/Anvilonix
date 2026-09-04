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

test('fleet view includes a read-only Backup Server panel polling Anvilonix', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /function backupStatusSectionHtml\(/);
  assert.match(js, /\/api\/backup-status/);
  assert.match(js, /fleet-backup-section/);
  // Never a page-breaking error — unreachable/unconfigured degrades to a message.
  assert.match(js, /status\.reachable/);
});

test('Backup Server panel links out to Anvilonix\'s own UI when a public URL is configured', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /status\.publicUrl/);
  assert.match(js, /target="_blank"/);
});
