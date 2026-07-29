import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupStore } from '../lib/backupStore.js';

async function tmpStore() { const dir = await mkdtemp(join(tmpdir(), 'bktgt-')); return createBackupStore(join(dir, 'backups.json')); }

test('addTarget returns without secretEnc; getTarget includes it', async () => {
  const s = await tmpStore();
  const saved = await s.addTarget({ name: 'minio', type: 's3', config: { bucket: 'b' }, secretEnc: { ct: 'x' } });
  assert.ok(saved.id);
  assert.equal(saved.secretEnc, undefined);       // never leaked
  const full = await s.getTarget(saved.id);
  assert.deepEqual(full.secretEnc, { ct: 'x' });   // internal use only
});

test('listTargets omits secrets; updateTarget merges; deleteTarget removes', async () => {
  const s = await tmpStore();
  const a = await s.addTarget({ name: 'a', type: 's3', config: {}, secretEnc: { ct: 'x' } });
  const list = await s.listTargets();
  assert.equal(list.length, 1);
  assert.equal(list[0].secretEnc, undefined);
  const up = await s.updateTarget(a.id, { name: 'renamed' });
  assert.equal(up.name, 'renamed');
  assert.equal(up.secretEnc, undefined);
  await s.deleteTarget(a.id);
  assert.deepEqual(await s.listTargets(), []);
});
