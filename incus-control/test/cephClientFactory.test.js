import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCephClientFactory } from '../lib/cephClientFactory.js';

test('cephClientFor builds a client whose getHealth/getOsdStatus/getPools are callable', async () => {
  const cephClientFor = makeCephClientFactory();
  const client = cephClientFor({
    cephUrl: 'https://127.0.0.1:1', // unreachable on purpose — this test only checks shape, not connectivity
    cephFingerprint: 'aa',
    cephApiUser: 'admin',
    cephApiKey: 'key',
  });
  assert.equal(typeof client.getHealth, 'function');
  assert.equal(typeof client.getOsdStatus, 'function');
  assert.equal(typeof client.getPools, 'function');
});
