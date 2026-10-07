import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppSource } from './_appSource.js';

test('create-instance target picker shows each member\'s storage % and flags a member at/over the pressure threshold', async () => {
  const js = await readAppSource();
  const start = js.indexOf('async function populateCreateOptions()');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /const storagePct = m\.storageTotal \? Math\.round\(\(m\.storageUsed \/ m\.storageTotal\) \* 100\) : null;/);
  assert.match(fn, /storagePct == null \? '' : `, \$\{storagePct\}% storage`/);
  assert.match(fn, /storagePct != null && storagePct >= 85/);
  assert.match(fn, /⚠/);
});
