import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('resource quick-view dialog exists', () => {
  assert.match(html, /id="resource-quickview-dialog"/);
  assert.match(html, /id="rqv-title"/);
  assert.match(html, /id="rqv-body"/);
  assert.match(html, /id="rqv-close"/);
});

test('center resource rows are clickable and carry admin-only edit/delete actions', () => {
  assert.match(js, /function resourceTable/);
  assert.match(js, /class="center-resource-row" data-center-view=/);
  assert.match(js, /data-center-edit=/);
  assert.match(js, /data-center-delete=/);
});

test('row click dispatches to the full editor for admins, read-only/quick-view otherwise', () => {
  assert.match(js, /async function viewOrEditResource/);
  assert.match(js, /isAdmin = document\.body\.dataset\.role === 'admin'/);
  assert.match(js, /canEdit = isAdmin && \(kind !== 'networks' \|\| \(item && item\.managed\)\)/);
  assert.match(js, /function makeDialogReadOnly/);
  assert.match(js, /async function viewResourceReadOnly/);
  assert.match(js, /function openResourceQuickView/);
});

test('save/delete flows refresh the active resource center, not just the legacy dialog', () => {
  assert.match(js, /if \(\['networks', 'storage', 'profiles'\]\.includes\(appState\.activeCenter\)\) await loadResourceCenter\(appState\.activeCenter\)/);
});

test('center click delegation handles edit/delete/view for the active resource center', () => {
  assert.match(js, /editResource\(typeForTab\(appState\.activeCenter\), editBtn\.dataset\.centerEdit\)/);
  assert.match(js, /deleteResource\(typeForTab\(appState\.activeCenter\), delBtn\.dataset\.centerDelete\)/);
  assert.match(js, /viewOrEditResource\(appState\.activeCenter, row\.dataset\.centerView\)/);
});
