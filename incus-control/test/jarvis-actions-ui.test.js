import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('renderJarvisActionCard renders Approve/Reject buttons with the proposal id in data attributes', () => {
  assert.match(js, /function renderJarvisActionCard/);
  assert.match(js, /data-action-approve="\$\{escapeHtml\(pa\.id\)\}"/);
  assert.match(js, /data-action-reject="\$\{escapeHtml\(pa\.id\)\}"/);
});

test('approve/reject clicks are wired via delegation on #jarvis-messages, not per-button listeners', () => {
  assert.match(js, /jarvis-messages['"]\)\?\.addEventListener\('click'/);
});

test('approving calls POST /api/assistant/actions/:id/approve and rejecting calls the reject route', () => {
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/approve`\)/);
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/reject`\)/);
});

test('the action card CSS exists and reuses established custom properties, not invented ones', () => {
  assert.match(css, /\.jarvis-action-card\{/);
  assert.match(css, /var\(--panel2\)/);
});

test('the approved-card confirmation is action-agnostic, not hardcoded to "created" — Jarvis proposes 8 different write actions (create/delete/restore snapshots, create/delete/start/stop/restart instances), and a "created" suffix on e.g. a delete_snapshot approval would misleadingly contradict what actually happened', () => {
  const start = js.indexOf('function renderJarvisActionCard');
  const fnBody = js.slice(start, start + 800);
  const approvedLine = fnBody.split('\n').find((l) => l.includes("pa.resolved === 'approved'"));
  assert.ok(approvedLine, 'expected an approved-branch line in renderJarvisActionCard');
  assert.doesNotMatch(approvedLine, /created/i);
  assert.match(approvedLine, /pa\.description/);
});
