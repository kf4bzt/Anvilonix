import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const app = readAppSourceSync();
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const route = fs.readFileSync(new URL('../routes/instances.js', import.meta.url), 'utf8');

test('Image Center rows provide workload-aware launch actions', () => {
  assert.match(app, /data-launch-image/);
  assert.match(app, /Launch container/);
  assert.match(app, /Launch VM/);
  assert.match(app, /openImageLaunch/);
});

test('launch dialog includes source context, review, and start option', () => {
  assert.match(html, /create-source-card/);
  assert.match(html, /create-review/);
  assert.match(html, /c-start/);
});

test('instance API can start a newly created workload', () => {
  assert.match(route, /if \(body\.start\) await c\.instanceAction\(body\.name, 'start'\)/);
  assert.match(route, /res\.status\(201\)\.json\(\{ ok: true, name: body\.name \}\)/);
});
