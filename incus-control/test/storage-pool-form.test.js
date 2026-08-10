import test from 'node:test';
import assert from 'node:assert/strict';
import { POOL_DRIVERS, poolFormSchema, buildPoolConfig, validatePoolForm, buildClusterCreate } from '../lib/storagePoolForm.js';

test('schemas exist for all Phase-1 drivers with per-member metadata', () => {
  assert.deepEqual(POOL_DRIVERS, ['dir', 'nfs', 'btrfs', 'zfs', 'lvm', 'ceph']);
  assert.deepEqual(poolFormSchema('btrfs').perMember, ['source', 'size']);
  assert.deepEqual(poolFormSchema('ceph').perMember, []);
  assert.deepEqual(poolFormSchema('nfs').perMember, ['source']);
  assert.equal(poolFormSchema('nope'), null);
});

test('buildPoolConfig places name/driver/description top-level, rest under config, coerces + omits blanks', () => {
  const b = buildPoolConfig('zfs', { name: 'p1', description: 'd', 'zfs.pool_name': 'tank', 'zfs.clone_copy': true, size: '', source: 'tank/incus' });
  assert.equal(b.name, 'p1'); assert.equal(b.driver, 'zfs'); assert.equal(b.description, 'd');
  assert.equal(b.config['zfs.pool_name'], 'tank');
  assert.equal(b.config['zfs.clone_copy'], 'true'); // bool -> string
  assert.equal(b.config.source, 'tank/incus');
  assert.ok(!('size' in b.config)); // blank omitted
});

test('buildPoolConfig edit merges onto existing config and never touches immutable keys', () => {
  const existing = { description: 'old', config: { source: '/dev/sdb', size: '30GiB', 'btrfs.mount_options': 'compress' } };
  const b = buildPoolConfig('btrfs', { description: 'new', source: '/dev/sdX', 'btrfs.mount_options': 'compress-force' }, { edit: true, existing });
  assert.equal(b.description, 'new');
  assert.equal(b.config.source, '/dev/sdb');            // immutable preserved, not changed
  assert.equal(b.config['btrfs.mount_options'], 'compress-force'); // mutable updated
  assert.ok(!('name' in b) && !('driver' in b));         // not sent on edit
});

test('validatePoolForm enforces name + required driver keys', () => {
  assert.equal(validatePoolForm('ceph', { name: 'c', 'ceph.osd.pool_name': 'incus' }).ok, true);
  assert.equal(validatePoolForm('ceph', { name: 'c' }).ok, false);          // missing required pool name
  assert.equal(validatePoolForm('dir', { name: 'bad name' }).ok, false);    // bad name
  assert.equal(validatePoolForm('dir', { name: 'ok' }).ok, true);
});

test('buildClusterCreate: local driver -> per-member pending + final; ceph/standalone -> single', () => {
  const local = buildClusterCreate('btrfs', 'p', { description: 'd', 'btrfs.mount_options': 'x' }, [
    { target: 'n1', values: { source: '/dev/sda', size: '' } },
    { target: 'n2', values: { source: '/dev/sdb' } },
  ]);
  assert.equal(local.length, 3);
  assert.equal(local[0].target, 'n1'); assert.equal(local[0].body.config.source, '/dev/sda');
  assert.equal(local[2].target, null); // final cluster-wide
  assert.ok(!('source' in local[2].body.config)); // per-member key not in final
  assert.equal(local[2].body.config['btrfs.mount_options'], 'x');

  const single = buildClusterCreate('ceph', 'c', { 'ceph.osd.pool_name': 'incus' }, []);
  assert.equal(single.length, 1); assert.equal(single[0].target, null);
});

test('buildPoolConfig translates the nfs form-driver to Incus\'s real dir driver in the API body', () => {
  const b = buildPoolConfig('nfs', { name: 'shared', source: '/mnt/nfs-incus' });
  assert.equal(b.driver, 'dir'); // never the literal 'nfs' — Incus has no such driver
  assert.equal(b.config.source, '/mnt/nfs-incus');
});

test('buildClusterCreate translates nfs to dir in both per-member and final call bodies', () => {
  const calls = buildClusterCreate('nfs', 'shared', {}, [
    { target: 'n1', values: { source: '/mnt/nfs-incus' } },
    { target: 'n2', values: { source: '/mnt/nfs-incus' } },
  ]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.driver, 'dir');
  assert.equal(calls[1].body.driver, 'dir');
  assert.equal(calls[2].target, null);
  assert.equal(calls[2].body.driver, 'dir'); // final cluster-wide call, via buildPoolConfig internally
});
