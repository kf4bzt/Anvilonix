import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneCachedImages } from '../lib/imagePrune.js';

function fakeClient() {
  const deleted = [];
  const client = {
    listImages: async () => [
      { fingerprint: 'aaaa1111', cached: true, size: 100 },
      { fingerprint: 'bbbb2222', cached: false, size: 200 }, // not cached -> never touched
      { fingerprint: 'cccc3333', cached: true, size: 300 },  // in use -> skipped
    ],
    deleteImage: async (fp) => { deleted.push(fp); if (fp === 'cccc3333') throw new Error('image in use'); return { status: 'Success' }; },
  };
  client.deleted = deleted;
  return client;
}

test('prunes cached images, skips in-use and never touches non-cached', async () => {
  const client = fakeClient();
  const result = await pruneCachedImages(client);
  assert.deepEqual(result, { removed: 1, freed: 100, skipped: 1 });
  assert.deepEqual(client.deleted, ['aaaa1111', 'cccc3333']); // bbbb2222 (non-cached) never attempted
});
