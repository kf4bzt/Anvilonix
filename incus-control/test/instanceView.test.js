import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectInstance } from '../lib/instanceView.js';

const base = (over) => ({ name: 'web', type: 'container', status: 'Running', created_at: '2026-07-23T14:00:00Z', location: 'none', config: {}, state: {}, ...over });

test('classifies vm / oci / container', () => {
  assert.equal(projectInstance(base({ type: 'virtual-machine' }), 's').category, 'vm');
  assert.equal(projectInstance(base({ config: { 'image.type': 'oci' } }), 's').category, 'oci');
  assert.equal(projectInstance(base({ config: { 'image.type': 'squashfs' } }), 's').category, 'container');
});

test('host falls back to server name when location is none/empty; keeps a real location', () => {
  assert.equal(projectInstance(base({ location: 'none' }), 'tardis').host, 'tardis');
  assert.equal(projectInstance(base({ location: '' }), 'tardis').host, 'tardis');
  assert.equal(projectInstance(base({ location: 'node-2' }), 'tardis').host, 'node-2');
});

test('maps image, created, ipv4, and core fields', () => {
  const out = projectInstance(base({
    config: { 'image.description': 'Debian bookworm amd64', 'image.type': 'squashfs' },
    state: { network: { eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] } }, memory: { usage: 52428800 } },
  }), 'srv');
  assert.deepEqual(out, {
    name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50',
    host: 'srv', createdAt: '2026-07-23T14:00:00Z', image: 'Debian bookworm amd64', category: 'container', memory: 52428800,
  });
});

test('memory defaults to 0 when no state', () => {
  assert.equal(projectInstance({ name: 'x', type: 'container', config: {} }, 's').memory, 0);
});
