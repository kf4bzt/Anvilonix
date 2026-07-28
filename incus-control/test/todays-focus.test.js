import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('dashboard includes Today’s Focus briefing and responsibility navigation', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="today-focus-list"/);
  assert.match(html, /data-nav-group="protection"/);
  assert.match(html, />Protection</);
  assert.match(js, /function renderTodaysFocus\(\)/);
  assert.match(js, /Storage is/);
});
