import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAnvilonixStatus, matchSourceForServer, triggerAnvilonixBackup } from '../lib/anvilonixStatus.js';

test('fetchAnvilonixStatus GETs {url}/api/status with a bearer token and returns the parsed body', async (t) => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ sources: [], resources: [], storage: { bytesUsed: 0, backupCount: 0 } }) };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await fetchAnvilonixStatus({ url: 'http://anvilonix:8080', token: 'tok-123' });
  assert.equal(calls[0].url, 'http://anvilonix:8080/api/status');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok-123');
  assert.deepEqual(result, { sources: [], resources: [], storage: { bytesUsed: 0, backupCount: 0 } });
});

test('fetchAnvilonixStatus swallows any failure and returns null, never throws', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = async () => { throw new Error('network down'); };
  assert.equal(await fetchAnvilonixStatus({ url: 'http://anvilonix:8080', token: 't' }), null);

  globalThis.fetch = async () => ({ ok: false, status: 401 });
  assert.equal(await fetchAnvilonixStatus({ url: 'http://anvilonix:8080', token: 'wrong' }), null);
});

test('fetchAnvilonixStatus returns null immediately when url or token is missing (not configured)', async () => {
  assert.equal(await fetchAnvilonixStatus({ url: '', token: 't' }), null);
  assert.equal(await fetchAnvilonixStatus({ url: 'http://x', token: '' }), null);
});

test('matchSourceForServer finds the incus-type source whose apiUrl+fingerprint match the server', () => {
  const sources = [
    { id: 's1', type: 'incus', apiUrl: 'https://192.168.1.136:8443', fingerprint: 'AA:BB' },
    { id: 's2', type: 'docker', host: '192.168.1.78', port: 2376 },
    { id: 's3', type: 'incus', apiUrl: 'https://other:8443', fingerprint: 'CC:DD' },
  ];
  const server = { id: 'srv-1', apiUrl: 'https://192.168.1.136:8443', fingerprint: 'AA:BB' };
  assert.equal(matchSourceForServer(sources, server).id, 's1');
});

test('matchSourceForServer returns null when no source matches', () => {
  const sources = [{ id: 's1', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA' }];
  assert.equal(matchSourceForServer(sources, { apiUrl: 'https://y:8443', fingerprint: 'BB' }), null);
  assert.equal(matchSourceForServer([], { apiUrl: 'https://y:8443', fingerprint: 'BB' }), null);
});


test('backup trigger sends the selected destination as JSON using only the trigger token', async t => {
 const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
 let sent;
 globalThis.fetch = async (url, options) => { sent = {url,options}; return {ok:true,json:async()=>({status:'running'})}; };
 await triggerAnvilonixBackup({url:'http://backups',token:'trigger',sourceId:'source',instance:'vm',destination:{mode:'target',targetId:'vault'}});
 assert.equal(sent.options.headers['Content-Type'],'application/json');
 assert.equal(sent.options.headers.Authorization,'Bearer trigger');
 assert.deepEqual(JSON.parse(sent.options.body),{destination:{mode:'target',targetId:'vault'}});
});
