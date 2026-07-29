import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('backups dialog exists and is opened from the instance row menu', () => {
  assert.match(html, /id="backups-dialog"/);
  assert.match(js, /function openBackups/);
  assert.match(js, /item\('Backups'/);
});

test('backups UI can create, download (export link), and delete', () => {
  assert.match(js, /\/backups`/);                     // list/create endpoint
  assert.match(js, /\/backups\/\$\{[^}]+\}\/export/); // download link to export
  assert.match(js, /function deleteBackup/);          // delete wired
});

test('backups dialog has a schedule + retention form and a runs list', () => {
  assert.match(html, /id="bk-sched-enabled"/);
  assert.match(html, /id="bk-sched-kind"/);
  assert.match(html, /id="bk-keep-last"/);
  assert.match(html, /id="bk-keep-days"/);
  assert.match(html, /id="bk-runs"/);
  assert.match(js, /function saveBackupSchedule/);
  assert.match(js, /backup-schedule/);
  assert.match(js, /\/backup-runs/);
});

test('backup targets admin UI and schedule target picker exist', () => {
  assert.match(html, /id="backup-targets-dialog"/);
  assert.match(html, /id="bk-sched-target"/);         // picker on the schedule form
  assert.match(html, /id="bt-type"/);                 // S3/SFTP type select
  assert.match(js, /function openBackupTargets/);
  assert.match(js, /function saveBackupTarget/);
  assert.match(js, /\/api\/backup-targets/);
  assert.match(js, /\/test`/);                         // test-connection call
});
