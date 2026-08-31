import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateServer, diffAlerts, staleDriftAlerts, DEFAULT_RULES } from '../lib/alertRules.js';

const cfg = { rules: DEFAULT_RULES };

test('unreachable server fires one critical alert and skips other rules', () => {
  const { firing } = evaluateServer({ serverId: 's', serverName: 'h', reachable: false, pools: [{ name: 'p', used: 10, total: 10 }] }, cfg, []);
  assert.equal(firing.length, 1);
  assert.equal(firing[0].rule, 'server-unreachable');
  assert.equal(firing[0].severity, 'critical');
});

test('storage-pressure fires at/over threshold with escalating severity', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, pools: [{ name: 'a', used: 90, total: 100 }, { name: 'b', used: 50, total: 100 }, { name: 'c', used: 96, total: 100 }] };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'storage-pressure');
  assert.deepEqual(firing.map((f) => f.subject).sort(), ['a', 'c']);
  assert.equal(firing.find((f) => f.subject === 'c').severity, 'critical');
});

test('instance-down only fires after the instance was seen Running', () => {
  const stopped = { serverId: 's', serverName: 'h', reachable: true, instances: [{ name: 'web', status: 'Stopped' }] };
  assert.equal(evaluateServer(stopped, cfg, []).firing.some((f) => f.rule === 'instance-down'), false); // never seen running
  const seen = evaluateServer({ ...stopped, instances: [{ name: 'web', status: 'Running' }] }, cfg, []).seenRunning;
  assert.ok(seen.includes('s:web'));
  assert.equal(evaluateServer(stopped, cfg, seen).firing.some((f) => f.rule === 'instance-down'), true);
});

test('instance-disk-pressure fires at/over threshold with escalating severity, and skips an instance with no size quota (total: 0)', () => {
  const s = {
    serverId: 's',
    serverName: 'h',
    reachable: true,
    instances: [
      { name: 'web', status: 'Running', used: 90, total: 100 },
      { name: 'db', status: 'Running', used: 50, total: 100 },
      { name: 'cache', status: 'Running', used: 96, total: 100 },
      { name: 'nolimit', status: 'Running', used: 999999, total: 0 },
    ],
  };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'instance-disk-pressure');
  assert.deepEqual(firing.map((f) => f.subject).sort(), ['cache', 'web']);
  assert.equal(firing.find((f) => f.subject === 'cache').severity, 'critical');
  assert.equal(firing.find((f) => f.subject === 'web').severity, 'warning');
});

test('instance-disk-pressure respects a configured threshold and can be disabled', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, instances: [{ name: 'web', status: 'Running', used: 70, total: 100 }] };
  const lowThreshold = { rules: { ...DEFAULT_RULES, instanceDiskPressure: { enabled: true, thresholdPct: 60 } } };
  assert.equal(evaluateServer(s, lowThreshold, []).firing.some((f) => f.rule === 'instance-disk-pressure'), true);
  const disabled = { rules: { ...DEFAULT_RULES, instanceDiskPressure: { enabled: false } } };
  assert.equal(evaluateServer(s, disabled, []).firing.some((f) => f.rule === 'instance-disk-pressure'), false);
});

test('member-down fires for Evacuated/Offline', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, members: [{ name: 'n1', status: 'Online' }, { name: 'n2', status: 'Offline' }] };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'member-down');
  assert.deepEqual(firing.map((f) => f.subject), ['n2']);
});

test('member-memory-pressure fires at/over threshold with escalating severity, and skips a member with no state data', () => {
  const s = {
    serverId: 's',
    serverName: 'h',
    reachable: true,
    members: [
      { name: 'n1', status: 'Online', memoryUsed: 90, memoryTotal: 100 },
      { name: 'n2', status: 'Online', memoryUsed: 50, memoryTotal: 100 },
      { name: 'n3', status: 'Online', memoryUsed: 96, memoryTotal: 100 },
      { name: 'n4', status: 'Offline', memoryUsed: 0, memoryTotal: 0 },
    ],
  };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'member-memory-pressure');
  assert.deepEqual(firing.map((f) => f.subject).sort(), ['n1', 'n3']);
  assert.equal(firing.find((f) => f.subject === 'n3').severity, 'critical');
  assert.equal(firing.find((f) => f.subject === 'n1').severity, 'warning');
});

test('member-memory-pressure respects a configured threshold and can be disabled', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, members: [{ name: 'n1', status: 'Online', memoryUsed: 70, memoryTotal: 100 }] };
  const lowThreshold = { rules: { ...DEFAULT_RULES, memberMemoryPressure: { enabled: true, thresholdPct: 60 } } };
  assert.equal(evaluateServer(s, lowThreshold, []).firing.some((f) => f.rule === 'member-memory-pressure'), true);
  const disabled = { rules: { ...DEFAULT_RULES, memberMemoryPressure: { enabled: false } } };
  assert.equal(evaluateServer(s, disabled, []).firing.some((f) => f.rule === 'member-memory-pressure'), false);
});

test('member-storage-pressure fires per member/pool at/over threshold with escalating severity, subject is "member/pool"', () => {
  const s = {
    serverId: 's',
    serverName: 'h',
    reachable: true,
    memberPools: [
      { member: 'n1', name: 'local', used: 90, total: 100 },
      { member: 'n1', name: 'fast', used: 50, total: 100 },
      { member: 'n2', name: 'local', used: 96, total: 100 },
    ],
  };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'member-storage-pressure');
  assert.deepEqual(firing.map((f) => f.subject).sort(), ['n1/local', 'n2/local']);
  assert.equal(firing.find((f) => f.subject === 'n2/local').severity, 'critical');
  assert.equal(firing.find((f) => f.subject === 'n1/local').severity, 'warning');
});

test('member-storage-pressure respects a configured threshold and can be disabled', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, memberPools: [{ member: 'n1', name: 'local', used: 70, total: 100 }] };
  const lowThreshold = { rules: { ...DEFAULT_RULES, memberStoragePressure: { enabled: true, thresholdPct: 60 } } };
  assert.equal(evaluateServer(s, lowThreshold, []).firing.some((f) => f.rule === 'member-storage-pressure'), true);
  const disabled = { rules: { ...DEFAULT_RULES, memberStoragePressure: { enabled: false } } };
  assert.equal(evaluateServer(s, disabled, []).firing.some((f) => f.rule === 'member-storage-pressure'), false);
});

test('diffAlerts fires new, resolves gone, dedups existing', () => {
  const firing = [{ key: 's:a:', rule: 'a', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm' }];
  const first = diffAlerts({}, firing, '2026-01-01T00:00:00Z');
  assert.equal(first.toFire.length, 1);
  const second = diffAlerts(first.nextActive, firing, '2026-01-02T00:00:00Z');
  assert.equal(second.toFire.length, 0); // dedup
  assert.equal(second.nextActive['s:a:'].firstSeen, '2026-01-01T00:00:00Z'); // preserved
  const cleared = diffAlerts(first.nextActive, [], '2026-01-03T00:00:00Z');
  assert.equal(cleared.toResolve.length, 1);
});

test('incus-outdated fires when signals.daemonOutdated is true', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: true, daemonMismatched: false };
  const { firing } = evaluateServer(signals, {}, []);
  assert.ok(firing.some((f) => f.rule === 'incus-outdated'));
});

test('incus-version-mismatch fires when signals.daemonMismatched is true', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: false, daemonMismatched: true };
  const { firing } = evaluateServer(signals, {}, []);
  assert.ok(firing.some((f) => f.rule === 'incus-version-mismatch'));
});

test('neither fires when both flags are false or absent', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [] };
  const { firing } = evaluateServer(signals, {}, []);
  assert.equal(firing.some((f) => f.rule === 'incus-outdated' || f.rule === 'incus-version-mismatch'), false);
});

test('both rules can be disabled via config.rules', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: true, daemonMismatched: true };
  const config = { rules: { incusOutdated: { enabled: false }, incusVersionMismatch: { enabled: false } } };
  const { firing } = evaluateServer(signals, config, []);
  assert.equal(firing.some((f) => f.rule === 'incus-outdated' || f.rule === 'incus-version-mismatch'), false);
});

const HOUR = 3600000;
const stubDrift = (overrides) => ({ id: 'd1', serverId: 's', kind: 'update_instance_config', resourceName: 'web', status: 'pending', detectedAt: new Date(0).toISOString(), ...overrides });

test('staleDriftAlerts fires for a pending item older than the threshold, not for one younger', () => {
  const now = 25 * HOUR; // detectedAt is epoch 0, so age === now
  const old = staleDriftAlerts([stubDrift()], cfg, now);
  assert.equal(old.length, 1);
  assert.equal(old[0].rule, 'gitops-stale-drift');

  const young = staleDriftAlerts([stubDrift({ detectedAt: new Date(now - HOUR).toISOString() })], cfg, now);
  assert.equal(young.length, 0);
});

test('staleDriftAlerts excludes a not-actionable item regardless of age', () => {
  const out = staleDriftAlerts([stubDrift({ status: 'not-actionable' })], cfg, 100 * HOUR);
  assert.equal(out.length, 0);
});

test('staleDriftAlerts is suppressed entirely when the rule is disabled', () => {
  const config = { rules: { gitopsStaleDrift: { enabled: false } } };
  const out = staleDriftAlerts([stubDrift()], config, 100 * HOUR);
  assert.equal(out.length, 0);
});

test('staleDriftAlerts severity escalates from warning to critical past 2x the threshold', () => {
  const warn = staleDriftAlerts([stubDrift()], cfg, 25 * HOUR);
  assert.equal(warn[0].severity, 'warning');
  const critical = staleDriftAlerts([stubDrift()], cfg, 49 * HOUR);
  assert.equal(critical[0].severity, 'critical');
});

test('staleDriftAlerts produces a stable key across two calls with the same drift item, for diffAlerts dedup', () => {
  const a = staleDriftAlerts([stubDrift()], cfg, 25 * HOUR);
  const b = staleDriftAlerts([stubDrift()], cfg, 26 * HOUR);
  assert.equal(a[0].key, b[0].key);
});

test('staleDriftAlerts honors a configured thresholdHours', () => {
  const config = { rules: { gitopsStaleDrift: { enabled: true, thresholdHours: 1 } } };
  const out = staleDriftAlerts([stubDrift({ detectedAt: new Date(0).toISOString() })], config, 2 * HOUR);
  assert.equal(out.length, 1);
});
