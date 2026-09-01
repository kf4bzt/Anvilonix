import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the sidebar footer has an app-version element, populated from /api/me\'s version field on boot', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /<div class="app-version" id="app-version"><\/div>/);
  assert.match(js, /\$\('#app-version'\)\.textContent = me\.version \|\| ''/);
});
