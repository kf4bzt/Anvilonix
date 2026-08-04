import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTemplateStore } from '../lib/templateStore.js';

test('add/list/get/update/remove round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tpl-'));
  const store = createTemplateStore(join(dir, 'templates.json'));
  assert.deepEqual(await store.list(), []);
  const spec = { type: 'container', image: 'debian/12', cpu: '2', profiles: ['default'] };
  const t = await store.add({ name: 'standard-web', spec, createdBy: 'admin' });
  assert.ok(t.id);
  assert.equal(t.name, 'standard-web');
  assert.deepEqual(t.spec, spec);
  assert.equal((await store.get(t.id)).name, 'standard-web');
  await store.update(t.id, { name: 'renamed-web' });
  assert.equal((await store.get(t.id)).name, 'renamed-web');
  const newSpec = { type: 'virtual-machine', image: 'ubuntu/noble' };
  await store.update(t.id, { spec: newSpec });
  assert.deepEqual((await store.get(t.id)).spec, newSpec);
  assert.equal(await store.remove(t.id), true);
  assert.equal(await store.remove(t.id), false); // already gone
  assert.deepEqual(await store.list(), []);
});

test('name is trimmed on add and on update', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tpl-'));
  const store = createTemplateStore(join(dir, 'templates.json'));
  const t = await store.add({ name: '  padded  ', spec: {}, createdBy: 'admin' });
  assert.equal(t.name, 'padded');
  await store.update(t.id, { name: '  also padded  ' });
  assert.equal((await store.get(t.id)).name, 'also padded');
});
