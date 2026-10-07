import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppSource } from './_appSource.js';

const appJs = await readAppSource();

test('Storage Center create action uses module-safe event listeners', () => {
  assert.match(appJs, /id="center-create-resource"/);
  assert.match(appJs, /closest\('#center-create-resource'\)/);
  assert.doesNotMatch(appJs, /onclick="newCenterResource/);
});

test('Storage Center routes create requests to the storage-pool editor', () => {
  assert.match(appJs, /function typeForTab\(t\) \{ return t === 'storage' \? 'storage-pools' : t; \}/);
  assert.match(appJs, /'storage-pools': \{ name: '', driver: 'dir'/);
});
