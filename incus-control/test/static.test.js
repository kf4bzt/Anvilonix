import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp } from './_agent.js';

test('serves the SPA shell at /', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /Anvilonix/);
  // Admin server-registry controls must be present so servers can be added from the UI.
  assert.match(res.text, /id="add-server"/);
  assert.match(res.text, /id="configure-ceph"/);
  assert.match(res.text, /id="ceph-config-dialog"/);
  assert.match(res.text, /id="server-dialog"/);
  assert.match(res.text, /id="browse-images"/);
  assert.match(res.text, /id="instances-tbody"/);
  assert.match(res.text, /id="instances-cards"/);
  assert.match(res.text, /Virtual Machines/);
  assert.match(res.text, /id="c-source"/);
  assert.match(res.text, /id="c-registry"/);
  assert.match(res.text, /id="console-dialog"/);
  assert.match(res.text, /vendor\/xterm\/xterm\.js/);
  assert.match(res.text, /id="resources-dialog"/);
  assert.match(res.text, /id="resource-editor-dialog"/);
  assert.match(res.text, /id="users-dialog"/);
  assert.match(res.text, /id="ports-dialog"/);
  assert.match(res.text, /id="logs-dialog"/);
  assert.match(res.text, /id="explain-dialog"/);
  assert.match(res.text, /id="explain-title"/);
  assert.match(res.text, /id="explain-body"/);
  assert.match(res.text, /id="explain-close"/);
  assert.match(res.text, /id="logs-follow-btn"/);
  assert.match(res.text, /id="logs-tabs"/);
  assert.match(res.text, /id="drawer-log-tabs"/);
  assert.match(res.text, /id="c-profiles"/);
  assert.match(res.text, /id="config-dialog"/);
  assert.match(res.text, /id="users-btn"/);
  assert.match(res.text, /id="c-ports-section"/);
  assert.match(res.text, /id="c-add-port"/);
  assert.match(res.text, /id="cfg-cpu"/);
  assert.match(res.text, /id="cfg-memory"/);
  assert.match(res.text, /id="cfg-desc"/);
  assert.match(res.text, /id="cfg-config"/);
  assert.match(res.text, /id="cfg-save-config"/);
  assert.match(res.text, /id="nav-audit"/);
  assert.match(res.text, /id="nav-fleet"/);
  assert.match(res.text, /id="fleet-view"/);
  assert.match(res.text, /id="bulk-bar"/);
  assert.match(res.text, /id="select-all-instances"/);
  assert.match(res.text, /id="nav-cluster"/);
  assert.match(res.text, /id="cluster-view"/);
  assert.match(res.text, /id="c-target"/);
  assert.match(res.text, /id="alerts-explain-note"/);
  assert.match(res.text, /id="drawer-confidence-explain"/);
  assert.match(res.text, /id="drawer-confidence-suggest"/);
  assert.match(res.text, /id="drawer-confidence-explain-note"/);
  assert.match(res.text, /id="c-suggest"/);
});

test('styles.css defines a warn state for the fleet-dot indicator (used by Ceph health)', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/styles.css');
  assert.equal(res.status, 200);
  assert.match(res.text, /\.fleet-dot\.warn/);
});

test('serves the dashboard poller module', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/dashboardPoller.js');
  assert.equal(res.status, 200);
  assert.match(res.text, /export function createDashboardPoller/);
});

test('dashboard uses coordinated self-scheduling instead of the old interval', async () => {
  const { app } = await makeApp();
  // app.js is only the entry point; the poller lives in ui/widgets.js and the visibility hook in ui/centers.js.
  const texts = [];
  for (const path of ['/app.js', '/ui/widgets.js', '/ui/centers.js']) {
    const res = await request(app).get(path);
    assert.equal(res.status, 200, path);
    texts.push(res.text);
  }
  const all = texts.join('\n');
  assert.match(all, /createDashboardPoller/);
  assert.match(all, /visibilitychange/);
  assert.doesNotMatch(all, /setInterval\(refreshDashboard, 10000\)/);
});
