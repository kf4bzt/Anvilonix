import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('index.html has the login form and the app shell containers', () => {
  assert.match(html, /id="login-form"/);
  assert.match(html, /name="username"/);
  assert.match(html, /name="password"/);
  assert.match(html, /id="app-view"/);
  assert.match(html, /id="sources-table"/);
  assert.match(html, /id="add-source-form"/);
  assert.match(html, /id="backups-table"/);
  assert.match(html, /id="load-instance-form"/);
  assert.match(html, /id="schedule-form"/);
  assert.match(html, /id="runs-table"/);
  assert.match(html, /id="targets-table"/);
  assert.match(html, /id="add-target-form"/);
});

test('app.js drives login, sources, and the backup lifecycle routes', () => {
  assert.match(js, /'\/login'/);
  assert.match(js, /'\/logout'/);
  assert.match(js, /'\/api\/me'/);
  assert.match(js, /'\/api\/sources'/);
  assert.match(js, /\/api\/sources\/\$\{.*\}\/instances\/\$\{.*\}\/backups/);
  assert.match(js, /\/backups\/\$\{.*\}\/download/);
});

test('app.js hides admin/operator-only controls based on role', () => {
  assert.match(js, /isAdmin/);
  assert.match(js, /canOperate/);
});

test('app.js drives the schedule and run-history routes', () => {
  assert.match(js, /backup-schedule/);
  assert.match(js, /\/api\/backup-runs/);
});

test('backups and runs tables show the archive file name, not just the abstract backup name', () => {
  assert.match(html, /Archive file/);
  assert.match(js, /b\.file/);
  assert.match(js, /r\.file/);
});

test('backups and runs tables show a human-readable archive size', () => {
  assert.match(html, /<th>Size<\/th>/);
  assert.match(js, /function formatBytes/);
  assert.match(js, /formatBytes\(b\.bytes\)/);
  assert.match(js, /formatBytes\(r\.bytes\)/);
});

test('app.js drives target CRUD/test routes and offers a target picker on the schedule and manual-backup forms', () => {
  assert.match(js, /'\/api\/backup-targets'/);
  assert.match(js, /\/api\/backup-targets\/\$\{.*\}\/test/);
  assert.match(html, /id="schedule-target-select"/);
  assert.match(html, /id="manual-target-select"/);
  assert.match(js, /targetId/);
});

test('app.js offers Restore with an explicit, instance-naming confirmation', () => {
  assert.match(js, /\/backups\/\$\{.*\}\/restore/);
  assert.match(js, /DELETE the current/);
  assert.match(js, /data-restore-backup/);
});

test('add-source-form offers an Incus/Docker type toggle with Docker\'s own field shape', () => {
  assert.match(html, /id="source-type-select"/);
  assert.match(html, /data-source-fields="incus"/);
  assert.match(html, /data-source-fields="docker"/);
  assert.match(js, /source-type-select/);
  assert.match(js, /data-source-fields/);
  assert.match(js, /form\.get\('host'\)/);
});

test('a live Instances section lists every registered source\'s instances and lets you select one to load its backups', () => {
  assert.match(html, /id="instances-section"/);
  assert.match(html, /id="instances-table"/);
  assert.match(html, /id="instances-refresh"/);
  assert.match(js, /function loadInstances/);
  assert.match(js, /'\/api\/instances'/);
  assert.match(js, /data-select-instance/);
  assert.match(js, /form\.elements\.instance\.value = e\.target\.getAttribute\('data-instance-name'\)/);
});

test('app.js gives visible feedback while a request is in flight', () => {
  // Live-observed bug: "Back up now" streams a multi-hundred-MB export with no
  // other sign of progress, so a slow (but working) request looked identical to
  // a broken one. withBusy disables the button and swaps its label meanwhile.
  assert.match(js, /function withBusy/);
  assert.match(js, /withBusy\(e\.submitter,.*Backing up/);
});
