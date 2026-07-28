import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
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
