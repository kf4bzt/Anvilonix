import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the create-instance target picker shows per-member load, not just names, and Auto still defers to Incus', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('async function populateCreateOptions');
  const end = app.indexOf('\nfunction collectCreateFields', start);
  assert.ok(start !== -1 && end !== -1 && end > start, 'expected to locate populateCreateOptions before collectCreateFields');
  const fn = app.slice(start, end);
  assert.match(fn, /Auto \(let Incus place it\)/);
  assert.match(fn, /api\('GET', `\/api\/servers\/\$\{currentServer\}\/cluster`\)/);
  assert.match(fn, /memoryTotal/);
  assert.match(fn, /memPct/);
  assert.match(fn, /cpuThreads/);
  assert.match(fn, /unreachable/);
});
