import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUserStore } from '../lib/userStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'users-'));
  return createUserStore(join(dir, 'users.json'));
}

test('add + getByUsername (case-insensitive) + list', async () => {
  const s = await store();
  const u = await s.add({ username: 'Alice', passwordHash: 'h', role: 'operator' });
  assert.match(u.id, /^[0-9a-f-]{36}$/i);
  assert.equal(u.role, 'operator');
  assert.equal((await s.getByUsername('alice')).id, u.id);
  assert.equal((await s.list()).length, 1);
});

test('duplicate username (case-insensitive) throws', async () => {
  const s = await store();
  await s.add({ username: 'bob', passwordHash: 'h', role: 'viewer' });
  await assert.rejects(s.add({ username: 'BOB', passwordHash: 'h2', role: 'admin' }), /exists/);
});

test('update role/password; remove', async () => {
  const s = await store();
  const u = await s.add({ username: 'carol', passwordHash: 'h', role: 'viewer' });
  assert.equal((await s.update(u.id, { role: 'admin', passwordHash: 'h2' })).role, 'admin');
  assert.equal((await s.get(u.id)).passwordHash, 'h2');
  assert.equal(await s.update('nope', { role: 'admin' }), undefined);
  assert.equal(await s.remove(u.id), true);
  assert.deepEqual(await s.list(), []);
  assert.equal(await s.remove('nope'), false);
});
