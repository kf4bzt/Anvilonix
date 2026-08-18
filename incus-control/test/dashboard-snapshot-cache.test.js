import test from 'node:test';
import assert from 'node:assert/strict';
import { createDashboardSnapshotCache } from '../lib/dashboardSnapshotCache.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('returns a fresh value as a hit without regenerating', async () => {
  let now = 1000;
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    clock: () => now,
    generate: async (serverId) => {
      generateCalls += 1;
      return { serverId, generation: generateCalls };
    },
  });

  const generated = await cache.get('s1');
  now += 100;
  const hit = await cache.get('s1');

  assert.deepEqual(generated.value, { serverId: 's1', generation: 1 });
  assert.equal(generated.status, 'generated');
  assert.deepEqual(hit.value, generated.value);
  assert.equal(hit.status, 'hit');
  assert.equal(generateCalls, 1);
});

test('regenerates a value after its TTL expires', async () => {
  let now = 1000;
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    ttlMs: 100,
    clock: () => now,
    generate: async () => ({ generation: ++generateCalls }),
  });

  await cache.get('s1');
  now = 1100;
  const regenerated = await cache.get('s1');

  assert.equal(regenerated.status, 'generated');
  assert.deepEqual(regenerated.value, { generation: 2 });
  assert.equal(generateCalls, 2);
});

test('force bypasses a fresh value but still returns the new generation', async () => {
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async () => ({ generation: ++generateCalls }),
  });

  await cache.get('s1');
  const refreshed = await cache.get('s1', { force: true });

  assert.equal(refreshed.status, 'generated');
  assert.deepEqual(refreshed.value, { generation: 2 });
  assert.equal(generateCalls, 2);
});

test('force coalesces with an active generation', async () => {
  const generation = deferred();
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async () => {
      generateCalls += 1;
      return generation.promise;
    },
  });

  const first = cache.get('s1');
  const forced = cache.get('s1', { force: true });
  assert.equal(generateCalls, 1);

  generation.resolve({ generation: 1 });
  assert.equal((await first).status, 'generated');
  assert.equal((await forced).status, 'coalesced');
});

test('coalesces concurrent generation requests and reports each caller status', async () => {
  const generation = deferred();
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async () => {
      generateCalls += 1;
      return generation.promise;
    },
  });

  const first = cache.get('s1');
  const second = cache.get('s1');
  assert.equal(generateCalls, 1);

  generation.resolve({ generatedAt: 'now' });
  assert.equal((await first).status, 'generated');
  const coalesced = await second;
  assert.equal(coalesced.status, 'coalesced');
  assert.deepEqual(coalesced.value, { generatedAt: 'now' });
});

test('clear removes values for every server', async () => {
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async (serverId) => ({ serverId, generation: ++generateCalls }),
  });

  await cache.get('s1');
  await cache.get('s2');
  cache.clear();
  assert.equal((await cache.get('s1')).status, 'generated');
  assert.equal((await cache.get('s2')).status, 'generated');
  assert.equal(generateCalls, 4);
});

test('invalidation removes only the selected server value', async () => {
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async (serverId) => ({ serverId, generation: ++generateCalls }),
  });

  await cache.get('s1');
  await cache.get('s2');
  cache.invalidate('s1');
  const regenerated = await cache.get('s1');
  const other = await cache.get('s2');

  assert.equal(regenerated.status, 'generated');
  assert.equal(other.status, 'hit');
  assert.equal(generateCalls, 3);
});

test('invalidate detaches an active generation and prevents its later result from repopulating the cache', async () => {
  const generations = [];
  const cache = createDashboardSnapshotCache({
    generate: async () => {
      const generation = deferred();
      generations.push(generation);
      return generation.promise;
    },
  });

  const obsoleteRequest = cache.get('s1');
  cache.invalidate('s1');
  const replacementRequest = cache.get('s1');

  assert.equal(generations.length, 2);
  generations[1].resolve({ generation: 2 });
  assert.deepEqual((await replacementRequest).value, { generation: 2 });
  generations[0].resolve({ generation: 1 });
  assert.deepEqual((await obsoleteRequest).value, { generation: 1 });

  const cached = await cache.get('s1');
  assert.equal(cached.status, 'hit');
  assert.deepEqual(cached.value, { generation: 2 });
  assert.equal(generations.length, 2);
});

test('clear detaches every active generation and prevents obsolete results from repopulating the cache', async () => {
  const generations = new Map();
  const cache = createDashboardSnapshotCache({
    generate: async (serverId) => {
      const generation = deferred();
      const pending = generations.get(serverId) || [];
      pending.push(generation);
      generations.set(serverId, pending);
      return generation.promise;
    },
  });

  const obsoleteS1 = cache.get('s1');
  const obsoleteS2 = cache.get('s2');
  cache.clear();
  const replacementS1 = cache.get('s1');
  const replacementS2 = cache.get('s2');

  assert.equal(generations.get('s1').length, 2);
  assert.equal(generations.get('s2').length, 2);
  generations.get('s1')[1].resolve({ serverId: 's1', generation: 2 });
  generations.get('s2')[1].resolve({ serverId: 's2', generation: 2 });
  await Promise.all([replacementS1, replacementS2]);
  generations.get('s1')[0].resolve({ serverId: 's1', generation: 1 });
  generations.get('s2')[0].resolve({ serverId: 's2', generation: 1 });
  await Promise.all([obsoleteS1, obsoleteS2]);

  assert.deepEqual((await cache.get('s1')).value, { serverId: 's1', generation: 2 });
  assert.deepEqual((await cache.get('s2')).value, { serverId: 's2', generation: 2 });
  assert.equal(generations.get('s1').length, 2);
  assert.equal(generations.get('s2').length, 2);
});

test('a rejected generation is not cached and a later request can succeed', async () => {
  let generateCalls = 0;
  const cache = createDashboardSnapshotCache({
    generate: async () => {
      generateCalls += 1;
      if (generateCalls === 1) throw new Error('upstream unavailable');
      return { generation: generateCalls };
    },
  });

  await assert.rejects(cache.get('s1'), /upstream unavailable/);
  const recovered = await cache.get('s1');

  assert.equal(recovered.status, 'generated');
  assert.deepEqual(recovered.value, { generation: 2 });
  assert.equal(generateCalls, 2);
});
