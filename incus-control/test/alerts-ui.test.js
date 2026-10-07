import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('topbar has an alerts bell with a badge and a feed dialog', () => {
  assert.match(html, /id="alerts-bell"/);
  assert.match(html, /id="alerts-badge"/);
  assert.match(html, /id="alerts-dialog"/);
  assert.match(js, /function loadAlerts/);
  assert.match(js, /\/api\/alerts/);
});

test('admin alert config UI (rules + webhook + test) exists', () => {
  assert.match(html, /id="alert-config-dialog"/);
  assert.match(html, /id="ac-webhook-url"/);
  assert.match(js, /function saveAlertConfig/);
  assert.match(js, /\/api\/alert-config\/test/);
  assert.match(js, /\/ack`/);
});

test('fleet digest UI (enable, interval, send now, status readout) exists', () => {
  assert.match(html, /id="ac-digest-enabled"/);
  assert.match(html, /id="ac-digest-interval"/);
  assert.match(html, /id="ac-digest-send-now"/);
  assert.match(html, /id="ac-digest-status"/);
  assert.match(js, /function sendDigestNow/);
  assert.match(js, /\/api\/alert-config\/digest\/send-now/);
});
