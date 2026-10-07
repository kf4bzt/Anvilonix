import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const app = readAppSourceSync();
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('image launch suggests a unique editable workload name', () => {
  assert.match(app, /function suggestCreateName/);
  assert.match(app, /currentInstances\.map/);
  assert.match(app, /padStart\(2, '0'\)/);
  assert.match(app, /applySuggestedCreateName\(\{ force: true \}\)/);
  assert.match(html, /id="c-name-regenerate"/);
  assert.match(html, /You can change it/);
});

test('manual naming remains under administrator control', () => {
  assert.match(app, /createNameWasEdited = true/);
  assert.match(app, /Custom name selected/);
  assert.match(app, /force: true, next: true/);
});
