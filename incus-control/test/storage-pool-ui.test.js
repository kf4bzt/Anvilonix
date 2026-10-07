import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('storage pool editor dialog + driver picker exist', () => {
  assert.match(html, /id="pool-editor-dialog"/);
  assert.match(html, /id="pool-ed-driver"/);
  assert.match(html, /id="pool-ed-fields"/);
  assert.match(html, /id="pool-ed-permember"/);
});

test('pool form is driver/schema-driven, cluster-aware, and posts the form contract', () => {
  assert.match(js, /function openPoolEditor/);
  assert.match(js, /storage-pool-schemas/);
  assert.match(js, /function savePool/);
  assert.match(js, /perMember/);                 // per-member rows for clustered local drivers
  assert.match(js, /\/cluster`/);                // fetches cluster members
});

test('storage New/Edit route to the form, not the raw JSON editor', () => {
  assert.match(js, /rtab === 'storage'.*openPoolEditor|typeForTab\(rtab\) === 'storage-pools'/s);
  assert.match(js, /type === 'storage-pools'\) return openPoolEditor\('edit'/);
});

test('clustered create sends a per-member entry for every member (even ceph)', () => {
  // perMember is derived from the cluster member list, not from whether rows exist,
  // so ceph (no per-member fields) still gets the required pending step per member.
  assert.match(js, /poolClusterMembers\.map\(\(m\) => \(\{ target: m, values:/);
});

test('destructive-device warning: form note + confirm-on-save for /dev/ sources', () => {
  assert.match(html, /erase and reformat/i);            // persistent form note
  assert.match(js, /startsWith\('\/dev\/'\)/);          // detects block-device sources
  assert.match(js, /ERASE and reformat these block devices/); // confirm gate on create
});
