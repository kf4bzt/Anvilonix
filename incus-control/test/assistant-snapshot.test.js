import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../lib/assistantSnapshot.js';

function fakeStores({ servers = [], instancesByServer = {}, active = [] } = {}) {
  const getServerStore = () => ({ list: async () => servers });
  const clientFactory = async (server) => ({
    listInstances: async () => instancesByServer[server.id] || [],
    getResources: async () => ({}),
    listStoragePools: async () => [],
    storagePoolResources: async () => ({ space: {} }),
    listSnapshots: async () => [],
  });
  const getAlertStore = () => ({ snapshot: async () => ({ active, history: [] }) });
  const getUpdatesStore = () => ({ snapshot: async () => ({ latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} }) });
  return { getServerStore, clientFactory, getAlertStore, getUpdatesStore };
}

test('an empty fleet with no alerts produces a minimal, still-readable snapshot', async () => {
  const snapshot = await buildSnapshot(fakeStores({ servers: [] }));
  assert.match(snapshot, /Fleet snapshot \(0 servers\)/);
  assert.match(snapshot, /no servers registered/);
  assert.match(snapshot, /No active alerts\./);
});

test('a reachable server contributes an instance/confidence/storage line, with its name quoted for unambiguous extraction', async () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }];
  const snapshot = await buildSnapshot(fakeStores({ servers, instancesByServer: {} }));
  assert.match(snapshot, /Fleet snapshot \(1 server\)/);
  assert.match(snapshot, /"tardis-lab": reachable/);
  assert.match(snapshot, /0\/0 instances running/);
});

test('an unreachable server is isolated and does not break the rest of the snapshot', async () => {
  const getServerStore = () => ({ list: async () => [{ id: 's1', name: 'bad-server' }, { id: 's2', name: 'good-server' }] });
  const clientFactory = async (server) => {
    if (server.id === 's1') throw new Error('connection refused');
    return { listInstances: async () => [], getResources: async () => ({}), listStoragePools: async () => [], storagePoolResources: async () => ({ space: {} }), listSnapshots: async () => [] };
  };
  const getAlertStore = () => ({ snapshot: async () => ({ active: [], history: [] }) });
  const getUpdatesStore = () => ({ snapshot: async () => ({ latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} }) });
  const snapshot = await buildSnapshot({ getServerStore, clientFactory, getAlertStore, getUpdatesStore });
  assert.match(snapshot, /"bad-server": unreachable/);
  assert.match(snapshot, /"good-server": reachable/);
});

test('active alerts are summarized by severity and title', async () => {
  const active = [{ key: 'k1', severity: 'critical', title: 'tardis-lab is unreachable', message: 'The Incus API is not responding.' }];
  const snapshot = await buildSnapshot(fakeStores({ servers: [], active }));
  assert.match(snapshot, /Active alerts \(1\)/);
  assert.match(snapshot, /\[critical\] tardis-lab is unreachable/);
});
