import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSourceStore } from '../lib/sourceStore.js';

test('add/list/get/update/delete a source; credentials never come back plain', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-src-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSourceStore(join(dir, 'sources.json'));

  const added = await store.add({ name: 'lab-01', type: 'incus', apiUrl: 'https://192.168.1.190:8443', fingerprint: 'AA:BB', credEnc: { v: 1, iv: 'x', tag: 'y', ct: 'z' } });
  assert.ok(added.id);
  assert.equal(added.credEnc, undefined); // write-only, never echoed back

  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].credEnc, undefined);

  const raw = await store.getRaw(added.id); // only used internally by the collector, never by a route response
  assert.ok(raw.credEnc);

  const updated = await store.update(added.id, { name: 'lab-01-renamed' });
  assert.equal(updated.name, 'lab-01-renamed');
  assert.equal(updated.credEnc, undefined);

  assert.equal(await store.remove(added.id), true);
  assert.equal((await store.list()).length, 0);
});

test('get returns null for an unknown id; update returns null for an unknown id', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-src-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSourceStore(join(dir, 'sources.json'));
  assert.equal(await store.get('nope'), null);
  assert.equal(await store.update('nope', { name: 'x' }), null);
});
