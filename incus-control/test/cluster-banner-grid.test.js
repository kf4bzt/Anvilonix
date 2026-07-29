import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cluster page shows the destructive-operations warning banner', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(js, /cluster-warning/);
  assert.match(js, /Destructive operations/);
  // banner is prepended to both cluster branches (standalone + clustered)
  assert.ok((js.match(/\$\{CLUSTER_WARNING\}/g) || []).length >= 2);
  assert.match(css, /\.cluster-warning\{/);
});

test('background refresh does not un-hide the instances table over a full-screen view', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  // the instances-table reveal in renderInstances must be guarded by fullView
  assert.match(js, /const fullView =/);
  assert.match(js, /if \(!fullView\) \$\('\.instances-table-wrap'\)\?\.classList\.remove\('hidden'\)/);
});
