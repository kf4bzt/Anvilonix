import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the Jarvis AI tab button and panel exist in the Operations Center markup', () => {
  assert.match(html, /data-center-tab="jarvis"/);
  assert.match(html, /id="center-jarvis"/);
});

test('the tab button is gated to only show in the operations center', () => {
  assert.match(js, /tab-jarvis['"]\)\.classList\.toggle\('hidden', kind !== 'operations'\)/);
});

test('renderJarvisTab hides the config form for non-admin roles', () => {
  assert.match(js, /async function renderJarvisTab/);
  assert.match(js, /isAdmin = document\.body\.dataset\.role === 'admin'/);
});

test('renderJarvisTab is invoked from renderOperationsCenter', () => {
  const fnBody = js.slice(js.indexOf('async function renderOperationsCenter'), js.indexOf('async function renderOperationsCenter') + 4000);
  assert.match(fnBody, /renderJarvisTab\(\)/);
});
