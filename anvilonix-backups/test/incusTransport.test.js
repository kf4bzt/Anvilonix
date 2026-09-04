import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncusCall, normalizeFingerprint } from '../lib/incusTransport.js';

test('normalizeFingerprint strips colons/whitespace and lowercases', () => {
  assert.equal(normalizeFingerprint('AA:BB:CC'), 'aabbcc');
  assert.equal(normalizeFingerprint(' aa bb '), 'aabb');
});

test('createIncusCall returns sync metadata directly', async () => {
  const request = async () => ({ statusCode: 200, json: { type: 'sync', metadata: { name: 'backup-1' } } });
  const call = createIncusCall({ request });
  assert.deepEqual(await call('GET', '/1.0/instances/web-01/backups/backup-1'), { name: 'backup-1' });
});

test('createIncusCall polls an async operation to completion and returns it', async () => {
  const calls = [];
  const request = async (req) => {
    calls.push(req.path);
    if (req.path === '/1.0/instances/web-01/backups') return { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op-1' } };
    return { statusCode: 200, json: { metadata: { status_code: 200, status: 'Success' } } };
  };
  const call = createIncusCall({ request });
  const op = await call('POST', '/1.0/instances/web-01/backups', { name: 'backup-1' });
  assert.equal(op.status, 'Success');
  assert.deepEqual(calls, ['/1.0/instances/web-01/backups', '/1.0/operations/op-1/wait']);
});

test('createIncusCall throws on a failed operation', async () => {
  const request = async (req) => {
    if (req.method === 'POST') return { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op-1' } };
    return { statusCode: 200, json: { metadata: { status_code: 400, err: 'disk full' } } };
  };
  const call = createIncusCall({ request });
  await assert.rejects(() => call('POST', '/1.0/instances/web-01/backups', {}), /disk full/);
});

test('createIncusCall throws on an error envelope', async () => {
  const request = async () => ({ statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } });
  const call = createIncusCall({ request });
  await assert.rejects(() => call('GET', '/1.0/instances/nope/backups'), /not found/);
});

test('createIncusCall passes a stream + extra headers through to request() unchanged', async () => {
  const seen = [];
  const request = async (req) => { seen.push(req); return { statusCode: 200, json: { type: 'sync', metadata: { ok: true } } }; };
  const call = createIncusCall({ request });
  const fakeStream = { fake: 'stream' };
  await call('POST', '/1.0/instances', undefined, undefined, { stream: fakeStream, contentType: 'application/octet-stream', headers: { 'X-Incus-name': 'web-01' } });
  assert.equal(seen[0].stream, fakeStream);
  assert.equal(seen[0].contentType, 'application/octet-stream');
  assert.deepEqual(seen[0].headers, { 'X-Incus-name': 'web-01' });
});
