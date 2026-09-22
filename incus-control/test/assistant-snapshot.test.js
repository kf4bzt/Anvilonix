import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../lib/assistantSnapshot.js';

function fakeSummary({ total = 0, running = 0, worstPoolPct = null, score = 100, label = 'excellent' } = {}) {
  return { reachable: true, instances: { total, running }, worstPoolPct, confidence: { score, label } };
}

function fakeStores({ servers = [], summariesByServer = {}, active = [] } = {}) {
  const getServerStore = () => ({ list: async () => servers });
  const getSnapshotCache = () => ({
    get: async (serverId) => {
      const summary = summariesByServer[serverId];
      if (!summary) throw new Error('connection refused');
      return { value: summary };
    },
  });
  const getAlertStore = () => ({ snapshot: async () => ({ active, history: [] }) });
  return { getServerStore, getSnapshotCache, getAlertStore };
}

test('an empty fleet with no alerts produces a minimal, still-readable snapshot', async () => {
  const snapshot = await buildSnapshot(fakeStores({ servers: [] }));
  assert.match(snapshot, /Fleet snapshot \(0 servers\)/);
  assert.match(snapshot, /no servers registered/);
  assert.match(snapshot, /No active alerts\./);
});

test('a reachable server contributes an instance/confidence/storage line, with its name quoted for unambiguous extraction', async () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }];
  const snapshot = await buildSnapshot(fakeStores({ servers, summariesByServer: { s1: fakeSummary() } }));
  assert.match(snapshot, /Fleet snapshot \(1 server\)/);
  assert.match(snapshot, /"tardis-lab": reachable/);
  assert.match(snapshot, /0\/0 instances running/);
});

test('an unreachable server is isolated and does not break the rest of the snapshot', async () => {
  const servers = [{ id: 's1', name: 'bad-server' }, { id: 's2', name: 'good-server' }];
  const snapshot = await buildSnapshot(fakeStores({ servers, summariesByServer: { s2: fakeSummary() } }));
  assert.match(snapshot, /"bad-server": unreachable/);
  assert.match(snapshot, /"good-server": reachable/);
});

test('cluster node names are listed on the server line so they are not mistaken for other servers', async () => {
  const servers = [{ id: 's1', name: 'Incus-Cluster' }];
  const summary = fakeSummary({ total: 4, running: 3, score: 74, label: 'Needs attention' });
  summary.cluster = { enabled: true, memberNames: ['incus-lab01', 'incus-lab02', 'incus-lab03', 'incus-lab04'] };
  const snapshot = await buildSnapshot(fakeStores({ servers, summariesByServer: { s1: summary } }));
  assert.match(snapshot, /"Incus-Cluster": reachable/);
  assert.match(snapshot, /Cluster nodes: "incus-lab01", "incus-lab02", "incus-lab03", "incus-lab04"/);
  assert.match(snapshot, /members of this one server, not separate servers/);
});

test('active alerts are summarized by severity and title', async () => {
  const active = [{ key: 'k1', severity: 'critical', title: 'tardis-lab is unreachable', message: 'The Incus API is not responding.' }];
  const snapshot = await buildSnapshot(fakeStores({ servers: [], active }));
  assert.match(snapshot, /Active alerts \(1\)/);
  assert.match(snapshot, /\[critical\] tardis-lab is unreachable/);
});
