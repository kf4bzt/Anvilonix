import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const js = readAppSourceSync();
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
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/approve`, approvalBody\)/);
  assert.match(js, /api\('POST', `\/api\/assistant\/actions\/\$\{id\}\/reject`\)/);
});

test('the action card CSS exists and reuses established custom properties, not invented ones', () => {
  assert.match(css, /\.jarvis-action-card\{/);
  assert.match(css, /var\(--panel2\)/);
});

test('a failed approve/reject (expired ticket or other error) pushes an [Action expired]/[Action failed] notice into the conversation, not just a local UI state change', () => {
  const start = js.indexOf("$('#jarvis-messages')?.addEventListener('click'");
  assert.ok(start >= 0, 'expected the Jarvis action click handler');
  const end = js.indexOf('\n  });', start);
  assert.ok(end > start, 'expected the end of the Jarvis action click handler');
  const fnBody = js.slice(start, end);
  assert.match(fnBody, /catch \(err\)/);
  assert.match(fnBody, /\[Action expired\]/);
  assert.match(fnBody, /\[Action failed\]/);
  assert.match(fnBody, /NOT executed/);
  // Same displayRole trick as the approved/rejected notices — reaches the model as
  // role:'user' while rendering as a muted system notice, not a fake human message.
  const catchBody = fnBody.slice(fnBody.indexOf('catch (err)'));
  assert.match(catchBody, /displayRole: 'system'/);
});

test('the approved-card confirmation is action-agnostic, not hardcoded to "created" — Jarvis proposes 8 different write actions (create/delete/restore snapshots, create/delete/start/stop/restart instances), and a "created" suffix on e.g. a delete_snapshot approval would misleadingly contradict what actually happened', () => {
  const start = js.indexOf('function renderJarvisActionCard');
  const fnBody = js.slice(start, start + 800);
  const approvedLine = fnBody.split('\n').find((l) => l.includes("pa.resolved === 'approved'"));
  assert.ok(approvedLine, 'expected an approved-branch line in renderJarvisActionCard');
  assert.doesNotMatch(approvedLine, /created/i);
  assert.match(approvedLine, /pa\.description/);
});
