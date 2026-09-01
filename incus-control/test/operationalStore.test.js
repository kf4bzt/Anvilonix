import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOperationalStore } from '../lib/operationalStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'opstore-audit-'));
  return createOperationalStore(join(dir, 'operations.json'));
}

test('listAudit filters by serverId exactly', async () => {
  const s = await store();
  await s.appendAudit({ type: 'gitops', action: 'gitops.file.update', serverId: 's1', username: 'a', outcome: 'success' });
  await s.appendAudit({ type: 'gitops', action: 'gitops.file.update', serverId: 's2', username: 'a', outcome: 'success' });
  const rows = await s.listAudit({ serverId: 's1' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serverId, 's1');
});

test('listAudit combines serverId with type/username/outcome using AND semantics', async () => {
  const s = await store();
  await s.appendAudit({ type: 'gitops', action: 'a', serverId: 's1', username: 'alice', outcome: 'success' });
  await s.appendAudit({ type: 'gitops', action: 'b', serverId: 's1', username: 'bob', outcome: 'success' });
  await s.appendAudit({ type: 'instance', action: 'c', serverId: 's1', username: 'alice', outcome: 'success' });
  const rows = await s.listAudit({ serverId: 's1', type: 'gitops', username: 'alice' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, 'a');
});

test('listAudit with no serverId returns everything, unchanged from before this filter existed', async () => {
  const s = await store();
  await s.appendAudit({ type: 'gitops', action: 'a', serverId: 's1' });
  await s.appendAudit({ type: 'instance', action: 'b', serverId: 's2' });
  const rows = await s.listAudit();
  assert.equal(rows.length, 2);
});
