import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp } from './_agent.js';

test('serves the SPA shell at /', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /Incus Control/);
  // Admin server-registry controls must be present so servers can be added from the UI.
  assert.match(res.text, /id="add-server"/);
  assert.match(res.text, /id="configure-ceph"/);
  assert.match(res.text, /id="ceph-config-dialog"/);
  assert.match(res.text, /id="server-dialog"/);
  assert.match(res.text, /id="browse-images"/);
  assert.match(res.text, /id="images-dialog"/);
  assert.match(res.text, /id="instances-tbody"/);
  assert.match(res.text, /Virtual Machines/);
  assert.match(res.text, /id="c-source"/);
  assert.match(res.text, /id="c-registry"/);
  assert.match(res.text, /id="console-dialog"/);
  assert.match(res.text, /vendor\/xterm\/xterm\.js/);
  assert.match(res.text, /id="snapshots-dialog"/);
  assert.match(res.text, /id="health-dialog"/);
  assert.match(res.text, /id="resources-dialog"/);
  assert.match(res.text, /id="resource-editor-dialog"/);
  assert.match(res.text, /id="users-dialog"/);
  assert.match(res.text, /id="ports-dialog"/);
  assert.match(res.text, /id="logs-dialog"/);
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
});

test('styles.css defines a warn state for the fleet-dot indicator (used by Ceph health)', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/styles.css');
  assert.equal(res.status, 200);
  assert.match(res.text, /\.fleet-dot\.warn/);
});
