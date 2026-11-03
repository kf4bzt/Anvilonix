import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dataDir, dataPath } from '../lib/dataDir.js';

test('dataDir: defaults to the app data/ directory', () => {
  assert.match(dataDir({}), /[\\/]data$/);
  assert.equal(dataPath('users.json', {}), join(dataDir({}), 'users.json'));
});

test('dataDir: DATA_DIR moves every store', () => {
  assert.equal(dataDir({ DATA_DIR: '/var/lib/incus-control' }), '/var/lib/incus-control');
  assert.equal(dataPath('servers.json', { DATA_DIR: '/var/lib/incus-control' }), '/var/lib/incus-control/servers.json');
});
