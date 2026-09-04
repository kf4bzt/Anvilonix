import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeIncusInstance, normalizeDockerContainer } from '../lib/instanceList.js';

test('normalizeIncusInstance maps name/type/status, member empty for a non-clustered instance', () => {
  const inst = { name: 'web-01', type: 'container', status: 'Running', location: 'none' };
  assert.deepEqual(normalizeIncusInstance(inst), { name: 'web-01', type: 'container', status: 'Running', member: '' });
});

test('normalizeIncusInstance carries the cluster member through when the source is clustered', () => {
  const inst = { name: 'db-01', type: 'virtual-machine', status: 'Stopped', location: 'node-2' };
  assert.deepEqual(normalizeIncusInstance(inst), { name: 'db-01', type: 'virtual-machine', status: 'Stopped', member: 'node-2' });
});

test('normalizeIncusInstance treats a missing location the same as none', () => {
  const inst = { name: 'web-01', type: 'container', status: 'Running' };
  assert.equal(normalizeIncusInstance(inst).member, '');
});

test('normalizeDockerContainer strips the leading slash Docker always puts on container names', () => {
  const c = { Names: ['/web-01'], State: 'running', Image: 'nginx:latest' };
  assert.deepEqual(normalizeDockerContainer(c), { name: 'web-01', type: 'docker', status: 'running', image: 'nginx:latest' });
});

test('normalizeDockerContainer handles a missing Names array without throwing', () => {
  const c = { Names: [], State: 'exited', Image: 'nginx:latest' };
  assert.equal(normalizeDockerContainer(c).name, '');
});
