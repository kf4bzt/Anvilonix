import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();
const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('Recovery Center is rendered as a first-class workspace', () => {
  assert.match(html, /<section id="recovery-center" class="recovery-center hidden"/);
  assert.doesNotMatch(html, /<dialog id="global-recovery-dialog"/);
});

test('Recovery navigation activates the workspace instead of a modal', () => {
  const start = js.indexOf('function openGlobalRecoveryCenter()');
  const end = js.indexOf("$('#login-form')", start);
  const recoveryFunction = js.slice(start, end);
  assert.match(recoveryFunction, /classList\.remove\('hidden'\)/);
  assert.match(js, /setActiveNav\('nav-recovery'\)/);
  assert.match(recoveryFunction, /main\.classList\.add\('recovery-mode'\)/);
  assert.doesNotMatch(recoveryFunction, /main\.classList\.add\('center-mode'\)/);
  assert.match(css, /main\.recovery-mode > :not\(#recovery-center\)/);
  assert.match(css, /main\.recovery-mode > #recovery-center/);
  assert.doesNotMatch(js, /global-recovery-dialog.*showModal/);
});

test('ordinary dashboard refresh derives recovery rows from the shared snapshot', () => {
  const start = js.indexOf('function applyDashboardState(');
  const end = js.indexOf('\n}\n', start) + 2;
  const stateApplication = js.slice(start, end);
  assert.match(stateApplication, /state\.recovery/);
  assert.match(stateApplication, /recoveryHealth\(snapshots, schedule\)/);
  assert.doesNotMatch(stateApplication, /loadGlobalRecoveryCenter\(/);

  // The specialist Recovery workspace still owns its explicit per-instance detail refresh.
  assert.match(js, /async function loadGlobalRecoveryCenter\(\)/);
  assert.match(js, /instances\/\$\{encodeURIComponent\(instance\.name\)\}\/snapshots/);
});
