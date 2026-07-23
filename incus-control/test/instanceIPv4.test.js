import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instanceIPv4 } from '../lib/instanceIPv4.js';

test('returns the first global inet address, skipping lo / link / ipv6', () => {
  const inst = { state: { network: {
    lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] },
    eth0: { addresses: [
      { family: 'inet6', scope: 'global', address: 'fd00::1' },
      { family: 'inet', scope: 'link', address: '169.254.0.1' },
      { family: 'inet', scope: 'global', address: '192.168.1.140' },
    ] },
  } } };
  assert.equal(instanceIPv4(inst), '192.168.1.140');
});

test('empty when stopped / no state / no network', () => {
  assert.equal(instanceIPv4({ status: 'Stopped' }), '');
  assert.equal(instanceIPv4({ state: {} }), '');
  assert.equal(instanceIPv4({}), '');
  assert.equal(instanceIPv4({ state: { network: { lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] } } } }), '');
});
