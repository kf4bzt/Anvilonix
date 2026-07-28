import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('sidebar uses true responsibility-based navigation groups', () => {
  assert.match(html, /data-nav-group="infrastructure"/);
  assert.match(html, /data-nav-group="protection"/);
  assert.match(html, /data-nav-group="administration"/);
  const infra = html.match(/data-nav-group="infrastructure"[\s\S]*?<\/section>/)?.[0] || '';
  for (const id of ['browse-images','nav-networks','nav-storage','nav-profiles','health-btn']) {
    assert.match(infra, new RegExp(`id="${id}"`));
  }
});

test('navigation groups collapse and remember state', () => {
  assert.match(css, /\.nav-group\[data-open="false"\] \.nav-group-items/);
  assert.match(js, /initializeNavigationGroups/);
  assert.match(js, /localStorage\.setItem\(`incus-control\.nav\./);
});
