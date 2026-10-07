import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();
const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('workload sections have a dedicated workspace hero', () => {
  assert.match(html, /id="workload-hero"/);
  assert.match(html, /id="workload-title"/);
  assert.match(html, /id="workload-recommendation-title"/);
});

test('container, VM, and OCI navigation opens focused workload workspaces', () => {
  assert.match(js, /function showWorkloadCenter\(cat = 'all'\)/);
  assert.match(js, /container:\s*\{[\s\S]*title: 'Containers'/);
  assert.match(js, /vm:\s*\{[\s\S]*title: 'Virtual Machines'/);
  assert.match(js, /oci:\s*\{[\s\S]*title: 'Docker OCI'/);
  assert.match(js, /document\.querySelectorAll\('\.nav-subitem'\)[\s\S]*setCategoryFilter/);
});

test('workload mode removes dashboard-only information', () => {
  assert.match(css, /main\.workload-mode \.summary-grid/);
  assert.match(css, /main\.workload-mode \.today-focus/);
  assert.match(css, /main\.workload-mode \.bottom-grid/);
  assert.match(js, /main\.classList\.add\('workload-mode'\)/);
});

test('workload views calculate type-specific counts and recommendations', () => {
  assert.match(js, /function workloadItems/);
  assert.match(js, /function updateWorkloadWorkspace/);
  assert.match(js, /#workload-running/);
  assert.match(js, /#workload-stopped/);
  assert.match(js, /#workload-attention/);
});
