import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('New Instance dialog has a Load-from-template dropdown', () => {
  assert.match(html, /id="c-template"/);
  assert.match(js, /async function applyTemplate/);
  assert.match(js, /\/api\/templates/);
});

test('applyTemplate applies profiles/network/target best-effort (existence-checked against the live DOM), not unconditionally', () => {
  assert.match(js, /\.includes\(checkbox\.value\)|profiles \|\| \[\]\)\.includes/);
  assert.match(js, /c-network.*option|querySelectorAll\('#c-network option'\)/s);
});

test('applyTemplate restores ports via the existing portRow() builder, not a new port-rendering path', () => {
  assert.match(js, /portRow\(\)/);
});

test('Save-as-template button exists and posts the current form as a template spec', () => {
  assert.match(html, /id="c-save-template"/);
  assert.match(js, /\/api\/templates.*POST|POST.*\/api\/templates/);
});

test('Manage-templates dialog exists with rename/delete actions', () => {
  assert.match(html, /id="templates-dialog"/);
  assert.match(html, /id="manage-templates"/);
  assert.match(js, /PUT.*\/api\/templates\/|api\('PUT', `\/api\/templates/);
  assert.match(js, /DELETE.*\/api\/templates\/|api\('DELETE', `\/api\/templates/);
});

test('instance drawer has a Save-as-template button that derives a spec from the running instance', () => {
  assert.match(html, /id="drawer-save-template"/);
  assert.match(js, /template-spec/);
  assert.match(js, /async function saveAsTemplate/);
});

test('the New Instance dialog\'s own Save-as-template handler reuses saveAsTemplate, not a separate inline flow', () => {
  assert.match(js, /saveAsTemplate\(spec\)/);
});
