import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('profile editor dialog: name/desc, config, devices sections', () => {
  assert.match(html, /id="profile-editor-dialog"/);
  assert.match(html, /id="prof-ed-cpu"/);
  assert.match(html, /id="prof-ed-config"/);   // advanced key/value table
  assert.match(html, /id="prof-ed-devices"/);  // devices editor
  assert.match(html, /id="prof-ed-add-device"/);
});

test('profile form is schema-driven and routed from the Profiles tab', () => {
  assert.match(js, /function openProfileEditor/);
  assert.match(js, /profile-schema/);
  assert.match(js, /function saveProfile/);
  assert.match(js, /function renderDeviceCard/);
  assert.match(js, /f\.optionsFrom/);                       // dropdown for pool/network fields
  assert.match(js, /profResourceOptions\[f\.optionsFrom\]/);
  assert.match(js, /rtab === 'profiles'\) return openProfileEditor\('new'\)/);
  assert.match(js, /type === 'profiles'\) return openProfileEditor\('edit'/);
});
