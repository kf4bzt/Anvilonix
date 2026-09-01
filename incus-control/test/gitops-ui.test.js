import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the GitOps Center is wired: nav button, centerMeta, dispatch, and no-server-required gate', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-gitops"/);
  assert.match(js, /gitops:\s*\{\s*title:/); // centerMeta entry
  assert.match(js, /nav-gitops'\)\.addEventListener\('click', \(\) => openCenter\('gitops'\)\)/);
  assert.match(js, /kind !== 'audit' && kind !== 'updates' && kind !== 'gitops' && !currentServer/); // doesn't require a selected server
  assert.match(js, /else if \(kind === 'gitops'\) await loadGitopsCenter\(\);/);
  assert.match(js, /async function loadGitopsCenter\(/);
});

test('the GitOps Center populates the Health and Actions tabs (not left on the initial "Loading workspace…" placeholder)', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('async function loadGitopsCenter');
  const end = js.indexOf('\nfunction formatUpdateRowForExplain');
  const fn = js.slice(start, end > start ? end : undefined);
  assert.match(fn, /\$\('#center-health'\)\.innerHTML = /);
  assert.match(fn, /\$\('#center-actions'\)\.innerHTML = /);
});

test('the GitOps Center config form and drift list hit the expected API endpoints', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /\/api\/gitops\/drift/);
  assert.match(js, /\/api\/gitops\/config\/\$\{currentServer\}/);
  assert.match(js, /\/api\/gitops\/config\/\$\{currentServer\}\/sync-now/);
  assert.match(js, /\/api\/gitops\/drift\/\$\{b\.dataset\.gitopsApprove\}\/approve/);
  assert.match(js, /\/api\/gitops\/drift\/\$\{b\.dataset\.gitopsReject\}\/reject/);
});

test('the GitOps config form has an auto-apply checkbox, read back and saved as autoApplyInstanceConfig', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /id="gitops-auto-apply" \$\{cfg\?\.autoApplyInstanceConfig \? 'checked' : ''\}/);
  assert.match(js, /autoApplyInstanceConfig: \$\('#gitops-auto-apply'\)\.checked/);
});

test('the GitOps file editor dialog is wired: markup, functions, and its API endpoints', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="gitops-file-editor-dialog"/);
  assert.match(html, /id="gitops-ed-name"/);
  assert.match(html, /id="gitops-ed-yaml"/);
  assert.match(js, /function newGitopsFile\(/);
  assert.match(js, /async function editGitopsFile\(/);
  assert.match(js, /async function saveGitopsFile\(/);
  assert.match(js, /\/api\/gitops\/config\/\$\{currentServer\}\/files/);
  assert.match(js, /\/api\/gitops\/config\/\$\{currentServer\}\/file\?kind=\$\{kind\}&name=/);
  assert.match(js, /api\('PUT', `\/api\/gitops\/config\/\$\{currentServer\}\/file`/);
  assert.match(js, /gitops-ed-save'\)\?\.addEventListener\('click', saveGitopsFile\)/);
});

test('the GitOps file editor\'s "Available resources" panel is wired: markup, fetch, and both open paths', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="gitops-ed-resources-wrap"/);
  assert.match(html, /id="gitops-ed-resources"/);
  assert.match(js, /async function loadGitopsResourcePanel\(/);

  const panelStart = js.indexOf('async function loadGitopsResourcePanel');
  const panelEnd = js.indexOf('\nfunction newGitopsFile');
  const panelFn = js.slice(panelStart, panelEnd > panelStart ? panelEnd : undefined);
  assert.match(panelFn, /\/api\/servers\/\$\{currentServer\}\/resources/);

  const newStart = js.indexOf('function newGitopsFile');
  const newEnd = js.indexOf('\nasync function editGitopsFile');
  assert.match(js.slice(newStart, newEnd), /loadGitopsResourcePanel\(\)/);

  const editStart = js.indexOf('async function editGitopsFile');
  const editEnd = js.indexOf('\nasync function saveGitopsFile');
  assert.match(js.slice(editStart, editEnd), /loadGitopsResourcePanel\(\)/);
});

test('clicking an available resource name inserts it into the YAML textarea at the cursor', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /function insertAtCursor\(textarea, text\)/);
  const panelStart = js.indexOf('async function loadGitopsResourcePanel');
  const panelEnd = js.indexOf('\nfunction newGitopsFile');
  const panelFn = js.slice(panelStart, panelEnd > panelStart ? panelEnd : undefined);
  assert.match(panelFn, /data-gitops-insert="\$\{escapeHtml\(i\.name\)\}"/);
  assert.match(panelFn, /insertAtCursor\(\$\('#gitops-ed-yaml'\), b\.dataset\.gitopsInsert\)/);
});

test('drift rows render an expandable diff preview when a drift item carries d.diff', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('const rowHtml = (d) =>');
  const end = js.indexOf('\n  $(\'#center-resources\').innerHTML');
  const rowHtmlFn = js.slice(start, end > start ? end : undefined);
  assert.match(rowHtmlFn, /Array\.isArray\(d\.diff\) && d\.diff\.length/);
  assert.match(rowHtmlFn, /<details><summary>Show changes/);
  assert.match(rowHtmlFn, /f\.oldValue/);
  assert.match(rowHtmlFn, /f\.newValue/);
});

test('both the instance and profile templates include a commented-out devices example using nictype/parent, not network:, for the nic case', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('const GITOPS_FILE_TEMPLATES');
  const end = js.indexOf('\n};', start);
  const templates = js.slice(start, end);
  const instanceLine = templates.match(/instance: '([^']*)'/)[1];
  const profileLine = templates.match(/profile: '([^']*)'/)[1];
  assert.match(instanceLine, /# devices:/);
  assert.match(profileLine, /# devices:/);
  assert.match(instanceLine, /nictype: bridged/);
  assert.match(profileLine, /nictype: bridged/);
});

test('the resources panel labels each network with the correct nic device field (network: for managed, nictype/parent for an unmanaged bridge)', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const panelStart = js.indexOf('async function loadGitopsResourcePanel');
  const panelEnd = js.indexOf('\nfunction newGitopsFile');
  const panelFn = js.slice(panelStart, panelEnd > panelStart ? panelEnd : undefined);
  assert.match(panelFn, /const nicFieldHintFor = \(n\) =>/);
  assert.match(panelFn, /n\.managed/);
  assert.match(panelFn, /n\.type === 'bridge'/);
  assert.match(panelFn, /nicFieldHintFor\(n\)/);
});

test('the declared-files table has a Revert button per row, wired to revertGitopsFile with a confirm dialog first', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /data-gitops-revert-file="\$\{escapeHtml\(f\.kind\)\}::\$\{escapeHtml\(f\.name\)\}"/);
  assert.match(js, /data-gitops-revert-file\]'\)\.forEach\(\(b\) => b\.addEventListener\('click', \(\) => \{/);
  assert.match(js, /revertGitopsFile\(kind, name, b\)/);
  assert.match(js, /\/api\/gitops\/config\/\$\{currentServer\}\/file\/revert/);

  const start = js.indexOf('async function revertGitopsFile');
  const end = js.indexOf('\nfunction formatUpdateRowForExplain');
  const fn = js.slice(start, end > start ? end : undefined);
  assert.match(fn, /await confirmDialog\(/);
  assert.match(fn, /api\('POST', `\/api\/gitops\/config\/\$\{currentServer\}\/file\/revert`, \{ kind, name \}\)/);
});

test('the declared-files table has a Delete button per row, wired to deleteGitopsFile with a confirm dialog first', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /data-gitops-delete-file="\$\{escapeHtml\(f\.kind\)\}::\$\{escapeHtml\(f\.name\)\}"/);
  assert.match(js, /data-gitops-delete-file\]'\)\.forEach\(\(b\) => b\.addEventListener\('click', \(\) => \{/);
  assert.match(js, /deleteGitopsFile\(kind, name, b\)/);

  const start = js.indexOf('async function deleteGitopsFile');
  const end = js.indexOf('\nfunction formatUpdateRowForExplain');
  const fn = js.slice(start, end > start ? end : undefined);
  assert.match(fn, /await confirmDialog\(/);
  assert.match(fn, /api\('DELETE', `\/api\/gitops\/config\/\$\{currentServer\}\/file\?kind=\$\{kind\}&name=\$\{encodeURIComponent\(name\)\}`\)/);
});

test('the declared-files toolbar has New network/storage-pool file buttons, wired to newGitopsFile with the right kind and template', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /id="gitops-new-network">New network file/);
  assert.match(js, /id="gitops-new-storage-pool">New storage pool file/);
  assert.match(js, /gitops-new-network'\)\?\.addEventListener\('click', \(\) => newGitopsFile\('network'\)\)/);
  assert.match(js, /gitops-new-storage-pool'\)\?\.addEventListener\('click', \(\) => newGitopsFile\('storage-pool'\)\)/);
  assert.match(js, /network: 'type: bridge/);
  assert.match(js, /'storage-pool': 'driver: dir/);
});

test('the GitOps Audit tab is wired: markup, visibility toggle, and loadGitopsAuditTab', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="tab-gitops-audit"/);
  assert.match(html, /id="center-gitops-audit"/);
  assert.match(js, /\$\('#tab-gitops-audit'\)\.classList\.toggle\('hidden', kind !== 'gitops'\)/);
  assert.match(js, /async function loadGitopsAuditTab\(/);
  assert.match(js, /await loadGitopsAuditTab\(\);/); // called from loadGitopsCenter so the tab has data ready
});

test('loadGitopsAuditTab scopes to the current server and filters to GitOps-attributable actions only', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('async function loadGitopsAuditTab');
  const end = js.indexOf('\nasync function', start + 1);
  const fn = js.slice(start, end > start ? end : undefined);
  assert.match(fn, /if \(!currentServer\)/);
  assert.match(fn, /serverId: currentServer/);
  assert.match(fn, /e\.action\.includes\('\.viaGitOps'\) \|\| e\.action\.includes\('\.autoGitOps'\) \|\| e\.action\.startsWith\('gitops\.'\)/);
  assert.match(fn, /renderAuditRows\(lastGitopsAuditRows\)/);
});
