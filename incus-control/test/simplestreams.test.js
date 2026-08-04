import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteImages, createRemoteImages } from '../lib/simplestreams.js';

const fixture = {
  products: {
    'debian:12:amd64:default': {
      os: 'Debian', release: '12', release_title: 'bookworm', variant: 'default', arch: 'amd64',
      aliases: 'debian/12,debian/bookworm',
      versions: { '20240101_00:00': { items: { 'x.squashfs': { ftype: 'squashfs' }, 'd.img': { ftype: 'disk-kvm.img' } } } },
    },
    'alpine:3.19:amd64:default': {
      os: 'Alpine', release: '3.19', variant: 'default', arch: 'amd64',
      aliases: 'alpine/3.19',
      versions: { '20240102_00:00': { items: { 'r.tar.xz': { ftype: 'root.tar.xz' } } } }, // container only
    },
    'debian:12:arm64:default': {
      os: 'Debian', release: '12', arch: 'arm64', aliases: 'debian/12',
      versions: { '20240101_00:00': { items: { 'x.squashfs': { ftype: 'squashfs' } } } }, // wrong arch
    },
    'meta:only:amd64:default': {
      os: 'X', release: '1', arch: 'amd64', aliases: 'x/1',
      versions: { '1': { items: { 'incus.tar.xz': { ftype: 'incus.tar.xz' } } } }, // neither type
    },
  },
};

test('parseRemoteImages: arch filter, type detection, drops neither-type, first alias', () => {
  const list = parseRemoteImages(fixture, { arch: 'amd64' });
  const byAlias = Object.fromEntries(list.map((i) => [i.alias, i]));
  assert.ok(!('debian/12' in byAlias && byAlias['debian/12'].arch), 'no arch field leaked');
  // debian amd64: both types
  assert.deepEqual(byAlias['debian/12'], { alias: 'debian/12', os: 'Debian', release: 'bookworm', releaseRaw: '12', serial: '20240101_00:00', variant: 'default', container: true, vm: true });
  // alpine: container only
  assert.equal(byAlias['alpine/3.19'].container, true);
  assert.equal(byAlias['alpine/3.19'].vm, false);
  // arm64 debian filtered out; meta-only dropped
  assert.equal(list.filter((i) => i.alias === 'x/1').length, 0);
  assert.equal(list.length, 2);
});

test('parseRemoteImages exposes releaseRaw/serial/variant for freshness matching, without changing the existing release field', () => {
  const list = parseRemoteImages(fixture, { arch: 'amd64' });
  const alpine = list.find((i) => i.alias === 'alpine/3.19');
  assert.equal(alpine.releaseRaw, '3.19');
  assert.equal(alpine.release, '3.19'); // fixture has no release_title for alpine, so release === releaseRaw here
  assert.equal(alpine.serial, '20240102_00:00');
  assert.equal(alpine.variant, 'default');
});

test('createRemoteImages: fetches images.json via injected fetchFn and caches', async () => {
  let calls = 0;
  const fetchFn = async (url) => { calls++; assert.match(url, /streams\/v1\/images\.json$/); return { ok: true, json: async () => fixture }; };
  const fetchRemote = createRemoteImages({ fetchFn });
  const a = await fetchRemote({ imageServer: 'https://img.example', arch: 'amd64' });
  const b = await fetchRemote({ imageServer: 'https://img.example', arch: 'amd64' });
  assert.equal(a.length, 2);
  assert.deepEqual(a, b);
  assert.equal(calls, 1, 'second call served from cache');
});

test('createRemoteImages: non-ok fetch throws an exposed 502', async () => {
  const fetchFn = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const fetchRemote = createRemoteImages({ fetchFn });
  await assert.rejects(() => fetchRemote({ imageServer: 'https://x', arch: 'amd64' }), (e) => e.statusCode === 502 && e.expose === true);
});
