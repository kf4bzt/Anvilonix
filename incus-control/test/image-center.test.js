import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppSource } from './_appSource.js';

const appJs = await readAppSource();

test('Image Center keeps container and VM catalogs separate', () => {
  assert.match(appJs, /data-image-workload="container"/);
  assert.match(appJs, /data-image-workload="vm"/);
  assert.match(appJs, /Container images/);
  assert.match(appJs, /Virtual machine images/);
});

test('Image Center local source uses module-safe event listeners', () => {
  assert.match(appJs, /data-image-source="local"/);
  assert.match(appJs, /querySelectorAll\('\[data-image-source\]'\)/);
  assert.doesNotMatch(appJs, /onclick="renderImageCatalog\('local'\)"/);
});
