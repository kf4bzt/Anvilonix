import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('instances table has a Disk column header, next to Memory', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<th class="col-memory">Memory<\/th><th class="col-disk">Disk<\/th><th><\/th>/);
});

test('diskMetricEl shows raw used bytes with no bar when the instance has no size quota, and a % bar when it does', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('function diskMetricEl(inst)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /inst\.diskUsed \? fmtBytes\(inst\.diskUsed\) : '—'/);
  assert.match(fn, /const pct = inst\.diskTotal \? Math\.min\(100, \(inst\.diskUsed \/ inst\.diskTotal\) \* 100\) : 0;/);
});

test('instanceRow appends a disk cell built from diskMetricEl, and updateInstanceRow refreshes it in place', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const rowStart = js.indexOf('function instanceRow(inst)');
  const rowEnd = js.indexOf('\n}', rowStart);
  const rowFn = js.slice(rowStart, rowEnd);
  assert.match(rowFn, /const diskTd = document\.createElement\('td'\); diskTd\.className = 'metric-cell col-disk'; diskTd\.append\(diskMetricEl\(inst\)\);/);
  assert.match(rowFn, /tr\.append\(checkTd, nameTd, nodeTd, typeTd, statusTd, recoveryTd, confidenceTd, ipTd, portsTd, imgTd, createdTd, cpuTd, memTd, diskTd, actTd\);/);

  const updStart = js.indexOf('function updateInstanceRow(tr, inst)');
  const updEnd = js.indexOf('\n}', updStart);
  const updFn = js.slice(updStart, updEnd);
  assert.match(updFn, /paintMetric\(tds\[13\], 'disk', inst\)/);
});
