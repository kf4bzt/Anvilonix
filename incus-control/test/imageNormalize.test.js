import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocalImage } from '../lib/imageNormalize.js';

test('maps a raw Incus image, preferring the first alias', () => {
  const out = normalizeLocalImage({
    aliases: [{ name: 'debian/12' }],
    properties: { os: 'Debian', release: 'bookworm', description: 'Debian 12' },
    architecture: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789',
  });
  assert.deepEqual(out, { alias: 'debian/12', os: 'Debian', release: 'bookworm', arch: 'x86_64', type: 'container', fingerprint: 'abcdef0123456789', description: 'Debian 12', size: 0, cached: false, lastUsedAt: '', uploadedAt: '' });
});

test('falls back to a short fingerprint when there is no alias', () => {
  const out = normalizeLocalImage({ properties: {}, architecture: 'x86_64', type: 'virtual-machine', fingerprint: 'deadbeefcafebabe0000' });
  assert.equal(out.alias, 'deadbeefcafe');
  assert.equal(out.type, 'virtual-machine');
  assert.equal(out.os, '');
});

test('maps size, cached, and last-used (zero time becomes empty)', () => {
  const used = normalizeLocalImage({ fingerprint: 'ff00', properties: {}, size: 2048, cached: true, last_used_at: '2026-07-01T10:00:00Z', uploaded_at: '2026-06-01T09:00:00Z' });
  assert.equal(used.size, 2048);
  assert.equal(used.cached, true);
  assert.equal(used.lastUsedAt, '2026-07-01T10:00:00Z');
  assert.equal(used.uploadedAt, '2026-06-01T09:00:00Z');
  const never = normalizeLocalImage({ fingerprint: 'ff01', properties: {}, cached: false, last_used_at: '0001-01-01T00:00:00Z' });
  assert.equal(never.lastUsedAt, '');
  assert.equal(never.size, 0);
});
