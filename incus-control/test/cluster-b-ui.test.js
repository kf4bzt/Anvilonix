import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cluster formation controls are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="cluster-enable-dialog"/);
  assert.match(html, /id="cluster-join-dialog"/);
  assert.match(js, /function doEnableCluster\(/);
  assert.match(js, /function doAddMember\(/);
  assert.match(js, /function removeMember\(/);
  assert.match(js, /\/cluster\/enable`/);
  assert.match(js, /\/cluster\/members`/);
});
