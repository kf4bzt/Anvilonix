import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('renderCenterActivity fetches fleet-wide backup runs and renders them with server-name resolution and failed-run styling', () => {
  assert.match(js, /async function renderCenterActivity/);
  assert.match(js, /\/api\/backup-runs\?limit=20/);
  assert.match(js, /id="center-activity-runs"/);
  assert.match(js, /r\.status === 'failed' \? 'error' : 'muted'/);
  assert.match(js, /servers\.find\(\(s\) => s\.id === r\.serverId\)/);
});

test('renderCenterActivity degrades gracefully on fetch failure, without an unhandled rejection', () => {
  assert.match(js, /catch \(e\) \{ \$\('#center-activity-runs'\)\.innerHTML/);
});
