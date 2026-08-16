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

test('the target picker also shows each member\'s real CPU model, so a VM/container can be placed on a host whose CPU actually supports what it needs', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('async function populateCreateOptions');
  const end = app.indexOf('\nfunction collectCreateFields', start);
  const fn = app.slice(start, end);
  assert.match(fn, /m\.cpuModel/);
  // Every candidate option must be able to carry a CPU label, not just some — the whole
  // point is comparing members against each other before picking one.
  assert.match(fn, /const cpu = m\.cpuModel \? ` — \$\{m\.cpuModel\}` : '';/);
});
