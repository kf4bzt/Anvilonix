import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppSource } from './_appSource.js';

test('Image Center local view wires delete + prune', async () => {
  const js = await readAppSource();
  assert.match(js, /function deleteLocalImage\(/);
  assert.match(js, /function pruneImages\(/);
  assert.match(js, /function reloadLocalImages\(/);
  assert.match(js, /data-delete-image=/);
  assert.match(js, /id="image-prune"/);
  assert.match(js, /images\/prune/);
  assert.match(js, /\/images\/\$\{encodeURIComponent\(fingerprint\)\}/);
});
