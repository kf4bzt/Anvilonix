import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeUI} from '../public/workspace/native-ui.js';
// Every server-supplied string must reach the page as text. Feed each new dialog hostile
// values through the same entry points the page uses and look at the HTML it builds.
const X = '<img src=x onerror=alert(1)>"\'`';
function harness(t, snapshot, answer) {
  const previous = globalThis.document, errors = {hidden: true, textContent: ''}, none = {addEventListener() {}, querySelector: () => null};
  const form = {querySelector: () => none};
  const dialog = {open: false, innerHTML: '', querySelectorAll: () => [], setAttribute() {}, addEventListener() {}, querySelector: s => s === '.form-error' ? errors : s === 'form' ? form : {onclick: null}, showModal() { this.open = true; }, close() { this.open = false; }};
  globalThis.document = {createElement: () => dialog, body: {append() {}}};
  t.after(() => { globalThis.document = previous; });
  const ui = nativeUI({api: async url => answer(url), getSnapshot: () => snapshot, refresh: async () => {}, notice() {}});
  const click = async selector => { const button = {dataset: {policySource: 's1', policyServer: 'lab'}, onclick: null}; ui.bind({querySelectorAll: s => s === selector ? [button] : []}); await button.onclick(); await new Promise(r => setImmediate(r)); return dialog.innerHTML; };
  return {click, dialog};
}
const clean = html => { assert.ok(html.length > 50, 'dialog rendered'); assert.ok(!html.includes('<img src=x'), 'raw tag leaked'); assert.ok(!/onerror=alert\(1\)>/.test(html.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, '')), 'handler leaked'); };

test('user management escapes usernames and roles', async t => {
  const h = harness(t, {}, url => url === '/api/auth/me' ? {username: X} : [{id: X, username: X, role: X}]);
  clean(await h.click('[data-manage-users]'));
});
test('destinations escape names, buckets, endpoints and ids', async t => {
  const h = harness(t, {}, () => ({targets: [{id: X, name: X, type: X, manageable: true, config: {bucket: X, endpoint: X}, usage: {schedules: 1, archives: 2}}]}));
  clean(await h.click('[data-destinations]'));
});
test('identity audit escapes users, roles, app errors and extra accounts', async t => {
  const answer = () => ({checkedAt: new Date().toISOString(), rows: [{username: X, role: X, apps: {deploy: {state: 'role-differs', role: X}, backups: {state: 'missing'}}}], apps: {deploy: {name: 'Deploy', status: 'ok', extraUsers: [{username: X, role: X}], truncated: false}, backups: {name: 'Backups', status: 'unavailable', message: X, extraUsers: []}}});
  clean(await harness(t, {}, answer).click('[data-identity-audit]'));
});
test('connection check escapes connection and source names and endpoints', async t => {
  const answer = () => ({checkedAt: new Date().toISOString(), connections: [{id: X, name: X, apiUrl: X, state: 'no-source', sources: [{id: X, name: X}]}], orphans: [{id: X, name: X, apiUrl: X, reason: 'no-connection'}]});
  clean(await harness(t, {}, answer).click('[data-connection-check]'));
});
test('backup policy review escapes the source name and instance names', async t => {
  const snapshot = {backups: {data: {targets: [{id: 't', name: X}], sources: []}}};
  const answer = url => url.endsWith('/options') ? {sourceName: X, instanceCount: 1, current: null} : {};
  clean(await harness(t, snapshot, answer).click('[data-policy-source]'));
});
