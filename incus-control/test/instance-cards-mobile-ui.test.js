import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();
const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('instances-cards container exists as a sibling of the table wrap', () => {
  assert.match(html, /id="instances-cards"/);
});

test('renderInstanceCards and instanceCard exist and are wired into renderInstances', () => {
  assert.match(js, /function instanceCard\(inst\)/);
  assert.match(js, /function renderInstanceCards\(filtered\)/);
  assert.match(js, /renderInstanceCards\(filtered\)/);
});

test('instanceCard reuses the existing pill/metric helpers rather than duplicating them', () => {
  const start = js.indexOf('function instanceCard(inst)');
  const end = js.indexOf('\n}\n', start) + 3;
  const body = js.slice(start, end);
  assert.match(body, /applyStatusPill/);
  assert.match(body, /applyConfidencePill/);
  assert.match(body, /cpuMetricEl/);
  assert.match(body, /memMetricEl/);
  assert.match(body, /toggleRowMenu/);
});

test('toggleRowMenu anchors the menu generically (works for both a table cell and a card), not td-specific', () => {
  assert.doesNotMatch(js, /anchorBtn\.closest\('td'\)/);
  assert.match(js, /anchorBtn\.parentElement\.append\(menu\)/);
});

test('the table and card views are swapped by a CSS breakpoint at the app\'s existing 680px mobile width', () => {
  assert.match(css, /@media\(max-width:680px\)\{[^}]*\.instances-table-wrap\{display:none\}/);
  assert.match(css, /#instances-cards\{display:block\}/);
});
