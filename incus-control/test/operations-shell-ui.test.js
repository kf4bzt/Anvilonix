import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readAppSource } from './_appSource.js';

test('the daily dashboard leads with status and the instance table', async () => {
  const [html, css, js] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/styles.css', import.meta.url), 'utf8'),
    readAppSource(),
  ]);
  assert.match(html, /id="ops-strip"/);
  assert.match(html, /id="strip-confidence"/);
  assert.match(html, /id="attention-line"/);
  assert.match(html, /id="attention-filter"/);
  assert.match(js, /row-power op-only/);
  assert.match(js, /scope=instances/);
  assert.match(js, /function markInstancePending/);
  assert.match(js, /Starting…/);
  assert.match(css, /#infrastructure-confidence\.reveal-briefing/);
  assert.match(css, /body:not\(\[data-cols~="cpu"\]\) \.col-cpu/);
});
