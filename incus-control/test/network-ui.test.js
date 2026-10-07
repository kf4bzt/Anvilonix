import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('network editor dialog + type picker exist', () => {
  assert.match(html, /id="network-editor-dialog"/);
  assert.match(html, /id="net-ed-type"/);
  assert.match(html, /id="net-ed-fields"/);
  assert.match(html, /id="net-ed-permember"/);
});

test('network form is schema-driven, cluster-aware, routed from the Networks tab', () => {
  assert.match(js, /function openNetworkEditor/);
  assert.match(js, /network-schemas/);
  assert.match(js, /function saveNetwork/);
  assert.match(js, /netClusterMembers\.map\(\(m\) => \(\{ target: m, values:/); // per-member from member list
  assert.match(js, /rtab === 'networks'\) return openNetworkEditor\('new'\)/);
  assert.match(js, /type === 'networks'\) return openNetworkEditor\('edit'/);
});
