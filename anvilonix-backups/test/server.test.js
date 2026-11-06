import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

test('GET /healthz reports ok', async () => {
  const app = createApp({
    configPath: '/tmp/anv-nonexistent-config.json',
    usersPath: '/tmp/anv-nonexistent-users.json',
    sourcesPath: '/tmp/anv-nonexistent-sources.json',
    backupStorePath: '/tmp/anv-nonexistent-backups.json',
    snapshotStorePath: '/tmp/anv-nonexistent-snapshots.json',
    storageRoot: '/tmp/anv-nonexistent-storage',
  });
  const server = app.listen(0);
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(res.status, 200);
  const { version } = JSON.parse(await import('node:fs/promises').then((fs) => fs.readFile(new URL('../package.json', import.meta.url), 'utf8')));
  assert.deepEqual(await res.json(), { status: 'ok', service: 'anvilonix-backups', version });
  server.close();
});
