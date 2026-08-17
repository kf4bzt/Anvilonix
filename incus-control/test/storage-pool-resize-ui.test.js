import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('openPoolEditor fetches each cluster member\'s own pool config when editing a driver with a resizable size field', () => {
  const start = js.indexOf('async function openPoolEditor');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /schema\.perMember\.includes\('size'\)/);
  assert.match(fn, /\?target=\$\{encodeURIComponent\(m\)\}/);
  assert.match(fn, /perMemberExisting = Object\.fromEntries\(entries\);/);
});

test('renderPoolFields shows a per-member size editor in edit mode for clustered pools, disabled for source-backed members', () => {
  const start = js.indexOf('function renderPoolFields');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /clustered && mode === 'edit' && schema\.perMember\.includes\('size'\)/);
  // A source-backed member has no Incus-managed size to grow — the input must be
  // disabled for it, not just documented, so it can't be edited into a request the
  // server would reject anyway.
  assert.match(fn, /const hasSource = !!mCfg\.source;/);
  assert.match(fn, /const disabled = hasSource \? 'disabled' : '';/);
  assert.match(fn, /data-pm-size/);
  assert.match(fn, /data-current-size="\$\{escapeHtml\(curSize\)\}"/);
});

test('savePool only sends per-member sizes that actually changed, and never sends a disabled (source-backed) member\'s input', () => {
  const start = js.indexOf('async function savePool()');
  const end = js.indexOf('\nasync function', start + 1);
  const fn = js.slice(start, end);
  assert.match(fn, /if \(!input \|\| input\.disabled\) return;/);
  assert.match(fn, /if \(newSize && newSize !== \(row\.dataset\.currentSize \|\| ''\)\) perMemberSize\[row\.dataset\.member\] = newSize;/);
  assert.match(fn, /\{ driver, description, values, perMemberSize \}/);
});

test('the standalone (non-clustered) size field is no longer locked in edit mode — Incus supports growing it after creation', () => {
  // renderPoolFields' generic shared-field loop locks a field only when it's still
  // `immutable`; size is now `resizable` instead, so for a standalone pool (no cluster
  // members, so the per-member branch never triggers) it renders as a normal editable
  // input via that same generic loop — no separate code path needed for this case.
  const start = js.indexOf('function renderPoolFields');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /const locked = mode === 'edit' && f\.immutable \? 'disabled' : '';/);
});

test('the per-member size block explains the grow-only rule to the human, not just to the API', () => {
  const start = js.indexOf('function renderPoolFields');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /can only grow a loop-backed pool's size, never shrink it/);
});
