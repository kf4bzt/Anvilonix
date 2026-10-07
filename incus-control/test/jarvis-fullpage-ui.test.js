import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the Jarvis nav button and full-page view section exist in the markup', () => {
  assert.match(html, /id="nav-jarvis"/);
  assert.match(html, /id="jarvis-view"/);
});

test('the nav button starts hidden, gated the same way the launcher already is', () => {
  assert.match(html, /id="nav-jarvis" class="nav-item hidden"/);
  assert.match(js, /nav-jarvis['"]\)\?\.classList\.toggle\('hidden', !appState\.assistantEnabled\)/);
});

test('showJarvisView relocates the existing #jarvis-panel into #jarvis-view rather than creating a second chat UI', () => {
  assert.match(js, /function showJarvisView/);
  const fnBody = js.slice(js.indexOf('function showJarvisView'), js.indexOf('function showJarvisView') + 800);
  assert.match(fnBody, /jarvis-view['"]\)\.appendChild\(panel\)/);
  assert.match(fnBody, /classList\.add\('embedded'/);
  // Must not define a second messages array or render function for the full-page view.
  assert.doesNotMatch(js, /jarvisFullPageMessages|renderJarvisFullPage/);
});

test('restoreJarvisPanel is hooked into setActiveNav so leaving the Jarvis view is automatic, not duplicated per-view', () => {
  assert.match(js, /function restoreJarvisPanel/);
  const fnBody = js.slice(js.indexOf('function setActiveNav'), js.indexOf('function setActiveNav') + 400);
  assert.match(fnBody, /restoreJarvisPanel\(\)/);
});

test('the close button navigates to the Dashboard when the panel is embedded, instead of toggling open', () => {
  assert.match(js, /classList\.contains\('embedded'\)\) \{ showDashboard\(\); return; \}/);
});

test('the .embedded CSS override exists and does not modify the base .jarvis-panel slide-out rule', () => {
  assert.match(css, /\.jarvis-panel\.embedded\{/);
  assert.match(css, /\.jarvis-panel\{position:fixed/); // base rule unchanged
});
