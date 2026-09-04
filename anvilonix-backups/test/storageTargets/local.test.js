import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { localTarget } from '../../lib/storageTargets/local.js';

test('upload writes the stream under root/key; list/remove/test round-trip', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });

  await target.upload(Readable.from(['hello ', 'world']), 'lab-01/web-01/backup-1.tar.gz');
  assert.equal((await readFile(join(root, 'lab-01/web-01/backup-1.tar.gz'), 'utf8')), 'hello world');

  const listed = await target.list('lab-01/web-01/');
  assert.deepEqual(listed, ['lab-01/web-01/backup-1.tar.gz']);

  await target.test(); // no throw: root exists and is writable

  await target.remove('lab-01/web-01/backup-1.tar.gz');
  assert.deepEqual(await target.list('lab-01/web-01/'), []);
});

test('list on a nonexistent prefix returns empty, not an error', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  assert.deepEqual(await target.list('nope/'), []);
});

test('remove on a nonexistent key does not throw', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await target.remove('nope/nope.tar.gz');
});

test('download streams back exactly what was uploaded', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await target.upload(Readable.from(['abc', 'def']), 'x/y.tar.gz');
  const chunks = [];
  for await (const chunk of await target.download('x/y.tar.gz')) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString('utf8'), 'abcdef');
});

test('rejects a key that would escape root (path traversal)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await assert.rejects(() => target.upload(Readable.from(['x']), '../../etc/passwd'));
  await assert.rejects(() => target.download('../../etc/passwd'));
  await assert.rejects(() => target.list('../'));
});

test('stat reports size and an ISO mtime for an uploaded key', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await target.upload(Readable.from(['hello world']), 'lab-01/web-01/backup-1.tar.gz');
  const info = await target.stat('lab-01/web-01/backup-1.tar.gz');
  assert.equal(info.size, 11);
  assert.ok(!Number.isNaN(Date.parse(info.mtime)));
});

test('stat rejects a key that would escape root, and rejects a missing key', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'anv-local-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = localTarget({ root });
  await assert.rejects(() => target.stat('../../etc/passwd'));
  await assert.rejects(() => target.stat('nope/nope.tar.gz'));
});
