import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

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
  assert.match(html, /<th>Node<\/th>/);
  assert.match(html, /<th>Last backup<\/th>/);
  assert.match(html, /id="cluster-policy-form"/);
  assert.match(js, /backup-policy/);
  assert.match(js, /portable/);
  assert.match(html, /id="instances-refresh"/);
  assert.match(js, /function loadInstances/);
  assert.match(js, /'\/api\/instances'/);
  assert.match(js, /data-select-instance/);
  assert.match(js, /form\.elements\.instance\.value = e\.target\.getAttribute\('data-instance-name'\)/);
});

test('index.html links a real stylesheet, not an inline <style> block', () => {
  assert.match(html, /<link rel="stylesheet" href="\/styles\.css">/);
  assert.doesNotMatch(html, /<style>/);
});

test('the stylesheet uses the shared Anvilonix palette shipped with the app', () => {
  const palette = readFileSync(new URL('../public/anvilonix-palette.css', import.meta.url), 'utf8');
  assert.match(palette, /--anvilonix-canvas:/);
  assert.match(palette, /--anvilonix-primary:/);
  assert.match(css, /@import url\("\/anvilonix-palette\.css"\)/);
  assert.match(css, /--bg:\s*var\(--anvilonix-canvas\)/);
  assert.match(css, /--primary:\s*var\(--anvilonix-primary\)/);
  assert.match(css, /--danger:\s*var\(--anvilonix-danger\)/);
  assert.match(css, /Inter,\s*ui-sans-serif,\s*system-ui/);
});

test('the login heading is plain text on the charcoal field', () => {
  assert.match(css, /#login-view h1\s*\{[^}]*background:\s*none/);
  assert.doesNotMatch(css, /#login-view h1\s*\{[^}]*linear-gradient/);
});

test('primary call-to-action buttons are visually distinguished from secondary/ghost ones', () => {
  assert.match(html, /class="primary">Log in/);
  assert.match(html, /class="primary">Add source/);
  assert.match(html, /class="primary">Back up now/);
  assert.match(html, /class="ghost">Load backups/);
});

test('an admin-only Notifications section can save a webhook config and send a test notification', () => {
  assert.match(html, /id="notifications-section"/);
  assert.match(html, /id="notification-form"/);
  assert.match(html, /id="notification-test-btn"/);
  assert.match(js, /show\(\$\('#notifications-section'\), isAdmin\(\)\)/);
  assert.match(js, /async function loadNotificationConfig/);
  assert.match(js, /'\/api\/notification-config'/);
  assert.match(js, /\/api\/notification-config\/test/);
});

test('app.js gives visible feedback while a request is in flight', () => {
  // withBusy disables the button and swaps its label while a request is in
  // flight. The "Back up now" POST itself now responds as soon as the run is
  // recorded (fire-and-poll, see routes/backups.js — a multi-hundred-MB
  // export plus an off-site upload can run well past a proxy's timeout if the
  // response blocks on it), so withBusy only covers that brief POST; ongoing
  // progress is then visible via the runs table's 'running' status pill,
  // polled until the run finishes.
  assert.match(js, /function withBusy/);
  assert.match(js, /withBusy\(e\.submitter,.*Starting backup/);
  assert.match(js, /function pollRunUntilDone/);
});
