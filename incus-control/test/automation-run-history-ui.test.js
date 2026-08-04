import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function fnBody(source, name) {
  const start = source.indexOf(`async function ${name}`);
  const from = start !== -1 ? start : source.indexOf(`function ${name}`);
  assert.notEqual(from, -1, `${name} not found`);
  // Find the matching closing brace for the function starting at `from`.
  const braceStart = source.indexOf('{', from);
  let depth = 0, i = braceStart;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) break; }
  }
  return source.slice(from, i + 1);
}

test('renderOperationsCenter fetches fleet-wide backup runs and renders them with server-name resolution and failed-run styling', () => {
  const body = fnBody(js, 'renderOperationsCenter');
  assert.match(js, /async function renderOperationsCenter/);
  assert.match(body, /\/api\/backup-runs\?limit=20/);
  assert.match(body, /id="center-activity-runs"/);
  assert.match(body, /r\.status === 'failed' \? 'error' : 'muted'/);
  assert.match(body, /servers\.find\(\(s\) => s\.id === r\.serverId\)/);
});

test('renderOperationsCenter degrades gracefully on fetch failure, without an unhandled rejection', () => {
  const body = fnBody(js, 'renderOperationsCenter');
  assert.match(body, /catch \(e\) \{ \$\('#center-activity-runs'\)\.innerHTML/);
});

test('renderOperationsCenter is awaited from its dispatch site in openCenter', () => {
  assert.match(js, /if \(kind === 'operations'\) await renderOperationsCenter\(\);/);
});

test('renderCenterActivity is reverted to its original synchronous session-activity-only form, with no automation-runs code', () => {
  assert.match(js, /function renderCenterActivity\(\) \{/);
  assert.doesNotMatch(js, /async function renderCenterActivity/);
  const body = fnBody(js, 'renderCenterActivity');
  assert.doesNotMatch(body, /backup-runs/);
  assert.doesNotMatch(body, /center-activity-runs/);
  assert.doesNotMatch(body, /Automation runs/);
});
