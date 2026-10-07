import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { readAppSource } from './_appSource.js';

test('instance sort dropdown offers a Disk (largest first) option', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<option value="disk-desc">Disk \(largest first\)<\/option>/);
});

test('sortInstances(list, "disk-desc") sorts by diskUsed descending, treating missing diskUsed as 0, tie-broken by name', async () => {
  const js = await readAppSource();
  const start = js.indexOf('function sortInstances(list, mode)');
  const end = js.indexOf('\n}', start) + 2;
  const body = js.slice(start, end);
  const fn = vm.runInNewContext(`${body}; sortInstances;`);
  const list = [
    { name: 'b', diskUsed: 1000 },
    { name: 'a', diskUsed: 5000 },
    { name: 'c' }, // no diskUsed at all
    { name: 'd', diskUsed: 5000 },
  ];
  const sorted = fn(list, 'disk-desc');
  assert.deepEqual(Array.from(sorted, (i) => i.name), ['a', 'd', 'b', 'c']);
});
