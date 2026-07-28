import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOperationalStore } from '../lib/operationalStore.js';

// Regression: a single failed mutation must not permanently poison the write queue.
// The serialization chain is `queue = queue.then(...)`; a `.then()` on a rejected
// promise skips its callback and stays rejected, so before the fix one failed
// read/write left every subsequent mutation silently rejecting until restart.
test('a failed mutation does not poison later mutations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'opstore-'));
  const path = join(dir, 'operations.json');

  // Make the data path a directory: readFile()/rename() onto it fail, so the first
  // mutation rejects from inside the serialized section.
  await mkdir(path);
  const store = createOperationalStore(path);
  await assert.rejects(store.appendAudit({ type: 'recommendation', action: 'resolved' }));

  // Clear the blocker so reads/writes can succeed again.
  await rm(path, { recursive: true });

  // The queue must have recovered: this second mutation has to actually run and persist.
  const entry = await store.appendAudit({ type: 'recommendation', action: 'dismissed' });
  assert.ok(entry.id, 'second mutation should return a persisted entry');
  assert.equal(entry.action, 'dismissed');

  const audit = await store.listAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'dismissed');
});
