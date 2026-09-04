import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserStore, USERNAME_RE } from '../lib/userStore.js';

test('add/get/getByUsername/update/remove round-trip; username is case-insensitively unique', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-users-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createUserStore(join(dir, 'users.json'));

  const added = await store.add({ username: 'Admin', passwordHash: 'hash1', role: 'admin' });
  assert.ok(added.id);
  assert.equal(added.username, 'Admin');

  await assert.rejects(() => store.add({ username: 'admin', passwordHash: 'x', role: 'viewer' }), /username exists/);

  assert.equal((await store.getByUsername('ADMIN')).id, added.id);
  assert.equal((await store.get(added.id)).username, 'Admin');

  const updated = await store.update(added.id, { role: 'operator' });
  assert.equal(updated.role, 'operator');

  assert.equal(await store.remove(added.id), true);
  assert.equal(await store.get(added.id), undefined);
  assert.equal(await store.remove(added.id), false);
});

test('USERNAME_RE allows letters/digits/._- only', () => {
  assert.ok(USERNAME_RE.test('admin.01-ok_yes'));
  assert.ok(!USERNAME_RE.test('has space'));
  assert.ok(!USERNAME_RE.test('slash/no'));
});
