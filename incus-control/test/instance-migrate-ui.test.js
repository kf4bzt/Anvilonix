import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readAppSource } from './_appSource.js';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const js = await readAppSource();

test('the bulk-action bar has a Migrate button, appearing on Containers/Virtual Machines/Docker OCI since they share the one instance-list template', () => {
  assert.match(html, /id="bulk-bar"/);
  assert.match(html, /<button type="button" data-bulk="move">⇄ Migrate<\/button>/);
});

test('runBulk routes "move" straight to openMove, not through the generic typed-confirm dialog (the target-picker dialog already IS the confirmation)', () => {
  const start = js.indexOf('function runBulk(action)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /else if \(action === 'move'\) openMove\(names\);/);
});

test('openMove/doMove take an array of instance names, so the same dialog serves both the single-instance row menu and the multi-select bulk button', () => {
  assert.match(js, /async function openMove\(names\)/);
  assert.match(js, /async function doMove\(names\)/);
  // Row menu passes a single-item array, not a bare string — a real regression risk when
  // generalizing a function from a single value to a collection.
  assert.match(js, /item\('Migrate…', \(\) => openMove\(\[inst\.name\]\)\);/);
});

test('the move dialog lists every instance that will be migrated', () => {
  assert.match(html, /id="move-list" class="bulk-confirm-list"/);
  const start = js.indexOf('async function openMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /names\.forEach\(\(n\) => \{ const li = document\.createElement\('li'\); li\.textContent = n; list\.append\(li\); \}\);/);
});

test('the target-member picker is fetched fresh from the live cluster (not the stale shared clusterMembers global) and shows each member\'s real CPU model', () => {
  const start = js.indexOf('async function openMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /api\('GET', `\/api\/servers\/\$\{appState\.currentServer\}\/cluster`\)/);
  assert.doesNotMatch(fn, /for \(const m of appState\.clusterMembers\)/);
  assert.match(fn, /m\.cpuModel/);
});

test('the target-member picker also shows each member\'s storage %, so a target that\'s out of space is visible before the move is triggered, not after it fails', () => {
  const start = js.indexOf('async function openMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /m\.storageTotal \? Math\.round\(\(m\.storageUsed \/ m\.storageTotal\) \* 100\) : null/);
  assert.match(fn, /storagePct == null \? '' : `\$\{storagePct\}% storage`/);
});

test('the move dialog is blocked when there are no other cluster members, or Ceph health disallows migration', () => {
  const start = js.indexOf('async function openMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /\$\('#move-go'\)\.disabled = !members\.length;/);
  assert.match(fn, /cephMigrationBlock\(health\)/);
  assert.match(fn, /if \(block\.blocked\) \{\s*\n\s*\$\('#move-go'\)\.disabled = true;/);
});

test('doMove migrates each selected instance independently, reporting per-instance failures rather than aborting the whole batch on the first error', () => {
  const start = js.indexOf('async function doMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /for \(const name of names\) \{/);
  assert.match(fn, /catch \(e\) \{ results\.push\(\{ name, ok: false, error: e\.message \}\); logEvent/);
  assert.match(fn, /summarizeBulkResults\(results\)/);
});

test('doMove clears the bulk selection after a multi-instance migration, but leaves it untouched for a single-instance row-menu migration', () => {
  const start = js.indexOf('async function doMove(names)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /if \(names\.length > 1\) \{\s*\n\s*selectedInstances\.clear\(\);/);
});
