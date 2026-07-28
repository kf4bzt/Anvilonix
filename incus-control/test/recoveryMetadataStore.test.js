import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRecoveryMetadataStore } from '../lib/recoveryMetadataStore.js';

test('recovery metadata round-trip and removal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'incus-recovery-'));
  try {
    const store = createRecoveryMetadataStore(join(dir, 'metadata.json'));
    await store.set('server-1', 'web01', 'milestone-production', {
      purpose: 'baseline', label: 'Production Ready', notes: 'Verified nginx and database.', milestone: true,
    });
    const entry = await store.get('server-1', 'web01', 'milestone-production');
    assert.equal(entry.label, 'Production Ready');
    assert.equal(entry.milestone, true);
    assert.match(entry.notes, /nginx/);
    const list = await store.list('server-1', 'web01');
    assert.equal(Object.keys(list).length, 1);
    assert.equal(await store.remove('server-1', 'web01', 'milestone-production'), true);
    assert.equal(await store.get('server-1', 'web01', 'milestone-production'), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
