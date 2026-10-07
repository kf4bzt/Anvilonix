import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readAppSource } from './_appSource.js';

test('dashboard confidence is scoped and Operations Center is available', async () => {
  const [html, css, app] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/styles.css', import.meta.url), 'utf8'),
    readAppSource(),
  ]);
  assert.match(html, /id="infrastructure-confidence" class="[^"]*dashboard-only/);
  assert.match(css, /main\.workload-mode \.dashboard-only/);
  assert.match(html, /id="nav-operations"/);
  assert.match(app, /renderOperationsCenter/);
  assert.match(app, /estimatedMinutes/);
});
