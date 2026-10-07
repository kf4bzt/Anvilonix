import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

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

test('the config form has optional per-1M-token pricing inputs', () => {
  assert.match(js, /id="jarvis-price-input"/);
  assert.match(js, /id="jarvis-price-output"/);
  assert.match(js, /pricePerMillionInputTokens/);
  assert.match(js, /pricePerMillionOutputTokens/);
});

test('a Usage card exists, backed by GET \\/api\\/assistant\\/usage, with a reset action', () => {
  assert.match(js, /function loadJarvisUsage/);
  assert.match(js, /\/api\/assistant\/usage/);
  assert.match(js, /id="jarvis-usage-body"/);
  assert.match(js, /id="jarvis-usage-reset"/);
  assert.match(js, /\/api\/assistant\/usage\/reset/);
});
