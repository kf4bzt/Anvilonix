import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import tar from 'tar-stream';
import { dockerBackup } from '../lib/dockerBackup.js';

async function untarAll(gzStream) {
  const extract = tar.extract();
  const files = {};
  gzStream.pipe(createGunzip()).pipe(extract);
  for await (const entry of extract) {
    const chunks = [];
    for await (const c of entry) chunks.push(c);
    files[entry.header.name] = Buffer.concat(chunks);
  }
  return files;
}

test('packages inspect.json + one tar per named volume mount, skips bind mounts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = {
    inspectContainer: async () => ({
      Id: 'abc', Config: { Image: 'nginx' },
      Mounts: [
        { Type: 'volume', Name: 'web-01-data', Destination: '/data' },
        { Type: 'bind', Source: '/host/x', Destination: '/x' },
      ],
    }),
    getArchive: async (name, path) => Readable.from([`fake tar for ${path}`]),
  };
  let uploadedStream;
  const storageTarget = {
    upload: async (stream) => { uploadedStream = stream; },
    stat: async () => ({ size: 12345 }),
  };
  const result = await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  const files = await untarAll(uploadedStream);
  assert.ok(files['inspect.json']);
  assert.deepEqual(JSON.parse(files['inspect.json']).Config, { Image: 'nginx' });
  assert.equal(files['volumes/web-01-data.tar'].toString(), 'fake tar for /data');
  assert.equal(Object.keys(files).length, 2); // no image.tar, no bind mount
  assert.equal(result.name, 'backup-1');
  assert.equal(result.bytes, 12345);
});

test('includeImage:true also bundles image.tar', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = {
    inspectContainer: async () => ({ Config: { Image: 'nginx' }, Mounts: [] }),
    getArchive: async () => Readable.from(['x']),
    exportImage: async () => Readable.from(['fake image tar']),
  };
  let uploadedStream;
  const storageTarget = { upload: async (stream) => { uploadedStream = stream; }, stat: async () => ({ size: 1 }) };
  await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir, includeImage: true });
  const files = await untarAll(uploadedStream);
  assert.equal(files['image.tar'].toString(), 'fake image tar');
});

test('cleans up staged temp files on success', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = { inspectContainer: async () => ({ Config: {}, Mounts: [{ Type: 'volume', Name: 'v', Destination: '/d' }] }), getArchive: async () => Readable.from(['x']) };
  const storageTarget = { upload: async (stream) => { for await (const _ of stream); }, stat: async () => ({ size: 1 }) };
  await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  assert.deepEqual(await readdir(dir), []);
});

test('cleans up staged temp files even when the upload fails', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk4-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = { inspectContainer: async () => ({ Config: {}, Mounts: [] }), getArchive: async () => Readable.from(['x']) };
  const storageTarget = { upload: async () => { throw new Error('upload failed'); } };
  await assert.rejects(() => dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir }), /upload failed/);
  assert.deepEqual(await readdir(dir), []);
});
