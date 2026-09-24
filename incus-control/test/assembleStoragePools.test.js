import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleStoragePools } from '../lib/assembleStoragePools.js';

test('assembleStoragePools normalizes each pool with its space usage', async () => {
  const client = {
    listStoragePools: async () => [{ name: 'default', driver: 'dir' }],
    storagePoolResources: async () => ({ space: { used: 1073741824, total: 10737418240 } }),
  };
  const result = await assembleStoragePools(client);
  assert.deepEqual(result, [{ name: 'default', driver: 'dir', status: 'Unknown', used: 1073741824, total: 10737418240 }]);
});

test('assembleStoragePools tolerates a storagePoolResources failure for one pool (empty space, not a thrown error)', async () => {
  const client = {
    listStoragePools: async () => [{ name: 'broken', driver: 'zfs' }],
    storagePoolResources: async () => { throw new Error('unreachable'); },
  };
  const result = await assembleStoragePools(client);
  assert.deepEqual(result, [{ name: 'broken', driver: 'zfs', status: 'Unknown', used: 0, total: 0 }]);
});
