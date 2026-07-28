import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

test('Storage Center create action uses module-safe event listeners', () => {
  assert.match(appJs, /id="center-create-resource"/);
  assert.match(appJs, /closest\('#center-create-resource'\)/);
  assert.doesNotMatch(appJs, /onclick="newCenterResource/);
});

test('Storage Center routes create requests to the storage-pool editor', () => {
  assert.match(appJs, /function typeForTab\(t\) \{ return t === 'storage' \? 'storage-pools' : t; \}/);
  assert.match(appJs, /'storage-pools': \{ name: '', driver: 'dir'/);
});
