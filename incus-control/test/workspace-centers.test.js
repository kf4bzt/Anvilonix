import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('infrastructure resources open as full operational centers', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="operations-center"/);
  assert.match(html, /data-center-tab="overview"/);
  assert.match(html, /data-center-tab="health"/);
  assert.match(html, /data-center-tab="resources"/);
  assert.match(html, /data-center-tab="activity"/);
  assert.match(html, /data-center-tab="actions"/);
  assert.match(js, /openCenter\('images'\)/);
  assert.match(js, /openCenter\('networks'\)/);
  assert.match(js, /openCenter\('storage'\)/);
  assert.match(js, /openCenter\('profiles'\)/);
  assert.match(js, /openCenter\('health'\)/);
});
