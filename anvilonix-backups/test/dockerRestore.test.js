import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createGzip } from 'node:zlib';
import tar from 'tar-stream';
import { dockerRestore } from '../lib/dockerRestore.js';

async function fakeBackupTar({ inspect, volumes }) {
  const pack = tar.pack();
  pack.entry({ name: 'inspect.json' }, JSON.stringify(inspect));
  for (const [name, content] of Object.entries(volumes)) pack.entry({ name: `volumes/${name}.tar` }, content);
  pack.finalize();
  const gz = new PassThrough();
  pack.pipe(createGzip()).pipe(gz);
  return gz;
}

test('stops/removes an existing container, recreates volumes + container, injects data, starts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-drestore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const inspect = { Config: { Image: 'nginx', Env: ['A=1'] }, HostConfig: { Binds: [] }, Mounts: [{ Type: 'volume', Name: 'web-01-data', Destination: '/data' }] };
  const client = {
    inspectContainer: async () => { calls.push('inspect-check'); return {}; },
    stopContainer: async () => { calls.push('stop'); },
    removeContainer: async () => { calls.push('remove'); },
    createVolume: async (name) => { calls.push(`create-volume ${name}`); },
    createContainer: async (name, body) => { calls.push(`create-container ${name} ${body.Image}`); return { Id: 'new-id' }; },
    putArchive: async (id, path, stream) => { calls.push(`put-archive ${id} ${path}`); for await (const _ of stream); },
    startContainer: async (id) => { calls.push(`start ${id}`); },
  };
  const storageTarget = { download: async () => fakeBackupTar({ inspect, volumes: { 'web-01-data': 'fake vol data' } }) };
  await dockerRestore({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  assert.deepEqual(calls, [
    'inspect-check', 'stop', 'remove',
    'create-volume web-01-data',
    'create-container web-01 nginx',
    'put-archive new-id /data',
    'start new-id',
  ]);
});

test('when no existing container: skips stop/remove', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-drestore2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const inspect = { Config: { Image: 'nginx' }, HostConfig: {}, Mounts: [] };
  const client = {
    inspectContainer: async () => { const e = new Error('no such container'); e.statusCode = 404; throw e; },
    stopContainer: async () => { calls.push('stop'); },
    removeContainer: async () => { calls.push('remove'); },
    createContainer: async (name) => { calls.push(`create ${name}`); return { Id: 'new-id' }; },
    startContainer: async () => { calls.push('start'); },
  };
  const storageTarget = { download: async () => fakeBackupTar({ inspect, volumes: {} }) };
  await dockerRestore({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  assert.deepEqual(calls, ['create web-01', 'start']);
});
