import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServerStore } from '../lib/serverStore.js';

test('add/list/get/update/remove round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'srv-'));
  const store = createServerStore(join(dir, 'servers.json'));
  assert.deepEqual(await store.list(), []);
  const s = await store.add({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'ab:cd', createdBy: 'admin' });
  assert.ok(s.id);
  assert.equal((await store.get(s.id)).name, 'primary');
  await store.update(s.id, { name: 'renamed' });
  assert.equal((await store.get(s.id)).name, 'renamed');
  assert.equal(await store.remove(s.id), true);
  assert.deepEqual(await store.list(), []);
});
