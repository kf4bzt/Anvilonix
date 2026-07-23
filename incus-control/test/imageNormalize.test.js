import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocalImage } from '../lib/imageNormalize.js';

test('maps a raw Incus image, preferring the first alias', () => {
  const out = normalizeLocalImage({
    aliases: [{ name: 'debian/12' }],
    properties: { os: 'Debian', release: 'bookworm', description: 'Debian 12' },
    architecture: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789',
  });
  assert.deepEqual(out, { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: 'Debian 12' });
});

test('falls back to a short fingerprint when there is no alias', () => {
  const out = normalizeLocalImage({ properties: {}, architecture: 'x86_64', type: 'virtual-machine', fingerprint: 'deadbeefcafebabe0000' });
  assert.equal(out.alias, 'deadbeefcafe');
  assert.equal(out.type, 'virtual-machine');
  assert.equal(out.os, '');
});
