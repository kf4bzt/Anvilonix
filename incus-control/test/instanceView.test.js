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
    host: 'srv', createdAt: '2026-07-23T14:00:00Z', startedAt: '', image: 'Debian bookworm amd64', category: 'container', memory: 52428800,
    cpu: 0,
    diskUsed: 0,
    diskTotal: 0,
    ports: [],
    nics: [],
  });
});

test('memory defaults to 0 when no state', () => {
  assert.equal(projectInstance({ name: 'x', type: 'container', config: {} }, 's').memory, 0);
});

test('diskUsed comes from state.disk.root.usage; diskTotal from the root device\'s size quota, parsed to bytes', () => {
  const out = projectInstance(base({
    state: { disk: { root: { usage: 4294967296 } } },
    devices: { root: { type: 'disk', pool: 'default', path: '/', size: '30GiB' } },
  }), 's');
  assert.equal(out.diskUsed, 4294967296);
  assert.equal(out.diskTotal, 30 * 1024 ** 3);
});

test('diskUsed/diskTotal default to 0 when state has no disk data or the root device has no size quota', () => {
  const noQuota = projectInstance(base({
    state: { disk: { root: { usage: 1000 } } },
    devices: { root: { type: 'disk', pool: 'default', path: '/' } },
  }), 's');
  assert.equal(noQuota.diskUsed, 1000);
  assert.equal(noQuota.diskTotal, 0);
  assert.equal(projectInstance(base({}), 's').diskUsed, 0);
});

test('other disk devices (e.g. a host bind-mount) are never summed into diskUsed — only the root device is this instance\'s own footprint', () => {
  const out = projectInstance(base({
    state: { disk: { root: { usage: 1000 }, data: { usage: 999999999999 } } },
    devices: { root: { type: 'disk', pool: 'default', path: '/' }, data: { type: 'disk', source: '/mnt/big', path: '/data' } },
  }), 's');
  assert.equal(out.diskUsed, 1000);
});

test('parses proxy devices into ports, sorted by host port; ignores non-proxy devices', () => {
  const out = projectInstance(base({
    config: { 'image.type': 'oci' },
    devices: {
      'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
      'port-udp-5353': { type: 'proxy', listen: 'udp:0.0.0.0:5353', connect: 'udp:127.0.0.1:53' },
      root: { type: 'disk', pool: 'default', path: '/' },
    },
  }), 's');
  assert.deepEqual(out.ports, [
    { key: 'port-udp-5353', host: '5353', container: '53', protocol: 'udp' },
    { key: 'port-tcp-8080', host: '8080', container: '80', protocol: 'tcp' },
  ]);
});

test('reads proxy devices from expanded_devices when present', () => {
  const out = projectInstance(base({
    expanded_devices: { 'port-tcp-443': { type: 'proxy', listen: 'tcp:0.0.0.0:443', connect: 'tcp:127.0.0.1:8443' } },
  }), 's');
  assert.deepEqual(out.ports, [{ key: 'port-tcp-443', host: '443', container: '8443', protocol: 'tcp' }]);
});

test('no proxy devices yields an empty ports array; malformed proxy is skipped', () => {
  assert.deepEqual(projectInstance(base({ devices: { root: { type: 'disk' } } }), 's').ports, []);
  assert.deepEqual(projectInstance(base({ devices: { bad: { type: 'proxy', listen: 'tcp:0.0.0.0:8080' } } }), 's').ports, []); // no connect
});

test('falls back to os/release/variant when the image has no description', () => {
  const out = projectInstance(base({ config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.variant': 'cloud' } }), 's');
  assert.equal(out.image, 'Ubuntu noble cloud');
  assert.equal(projectInstance(base({ config: {} }), 's').image, '');
});


test('exposes only topology NIC fields including inherited devices', () => {
  const out = projectInstance(base({ expanded_devices: {
    eth0: { type: 'nic', network: 'br0', name: 'ens3', secret: 'hidden' },
    eth1: { type: 'nic', parent: 'lan0' }, root: { type: 'disk' },
  } }), 's');
  assert.deepEqual(out.nics, [
    { name: 'ens3', network: 'br0', parent: '' },
    { name: 'eth1', network: '', parent: 'lan0' },
  ]);
});

test('startedAt is the last start time of a running instance only', async () => {
  const { projectInstance } = await import('../lib/instanceView.js');
  assert.equal(projectInstance({ name: 'a', status: 'Running', last_used_at: '2026-11-19T10:00:00Z' }).startedAt, '2026-11-19T10:00:00Z');
  assert.equal(projectInstance({ name: 'a', status: 'Stopped', last_used_at: '2026-11-19T10:00:00Z' }).startedAt, '');
  assert.equal(projectInstance({ name: 'a', status: 'Running', last_used_at: '0001-01-01T00:00:00Z' }).startedAt, '');
});
