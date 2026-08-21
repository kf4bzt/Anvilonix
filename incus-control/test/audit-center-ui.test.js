import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('admin Audit center is wired and admin-gated', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-audit"[^>]*class="[^"]*admin-only/);
  assert.match(js, /function loadAuditCenter\(/);
  assert.match(js, /nav-audit'\)\.addEventListener\('click', \(\) => openCenter\('audit'\)\)/);
  assert.match(js, /audit:\s*\{\s*title:/);              // centerMeta entry
  assert.match(js, /kind !== 'audit' && kind !== 'updates' && kind !== 'gitops' && !currentServer/); // global-center guard bypass
  assert.match(js, /\/api\/operations\/audit\?/);         // fetch with filters
});
