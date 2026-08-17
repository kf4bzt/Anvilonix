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

test('renderPoolFields shows a per-member size editor in edit mode for clustered pools, keyed on whether Incus reports a size — never on whether `source` is present', () => {
  // Incus populates `source` for EVERY pool, loop-file or real device — for a loop pool
  // it's literally the loop file's own path (e.g. /var/lib/incus/disks/default.img), so
  // its presence can't distinguish "resizable" from "not". `size` is the real signal:
  // Incus only reports/accepts it for loop-backed pools. Confirmed against a real
  // cluster's pool, which had BOTH `source` and `size` set — a naive "has source ⇒ not
  // resizable" check would have wrongly disabled resizing on the exact pool this
  // feature exists for.
  const start = js.indexOf('function renderPoolFields');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /clustered && mode === 'edit' && schema\.perMember\.includes\('size'\)/);
  assert.match(fn, /const resizable = !!curSize;/);
  assert.match(fn, /const disabled = resizable \? '' : 'disabled';/);
  assert.doesNotMatch(fn, /mCfg\.source \? 'disabled'/);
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
