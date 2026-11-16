import { EventEmitter } from 'node:events';
import https from 'node:https';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHttpsTransport,
  normalizeFingerprint,
  openPinnedStream,
} from '../lib/incusTransport.js';
import { createIncusClient } from '../lib/incusClient.js';

const API_URL = 'https://192.0.2.10:8443';
const FINGERPRINT = 'AA:BB:CC';

function installFakeTimers(t) {
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => {
    timer.cleared = true;
  });
  return timers;
}

function fakeRequest() {
  const req = new EventEmitter();
  req.destroyedByDeadline = false;
  req.destroyCalls = 0;
  req.write = () => {};
  req.end = () => {};
  req.destroy = (error) => {
    req.destroyedByDeadline = true;
    req.destroyCalls += 1;
    req.destroyError = error;
    if (error) req.emit('error', error);
  };
  return req;
}

function fakeResponse({ fingerprint = FINGERPRINT, statusCode = 200 } = {}) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = { 'content-type': 'application/json' };
  res.socket = {
    getPeerCertificate: () => ({ fingerprint256: fingerprint }),
  };
  res.setEncoding = () => {};
  res.destroy = () => { res.destroyed = true; };
  return res;
}

function assertSafeTimeout(error, message) {
  assert.equal(error.statusCode, 502);
  assert.equal(error.expose, true);
  assert.equal(error.message, message);
  assert.equal(error.message.includes('192.0.2.10'), false);
  return true;
}

function emitJson(response, json) {
  response.emit('data', JSON.stringify(json));
  response.emit('end');
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test('normalizeFingerprint lowercases and strips colons/whitespace', () => {
  assert.equal(normalizeFingerprint('AB:CD:EF'), 'abcdef');
  assert.equal(normalizeFingerprint('  ab cd ef '), 'abcdef');
  assert.equal(normalizeFingerprint(''), '');
});

test('ordinary request rejects safely when response headers miss the absolute deadline', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  t.mock.method(https, 'request', () => req);
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    headerTimeoutMs: 17,
    totalTimeoutMs: 41,
  });

  const result = request({ method: 'GET', path: '/1.0' });
  assert.deepEqual(timers.map(({ delay }) => delay), [17, 41]);
  timers[0].callback();

  await assert.rejects(result, (error) => assertSafeTimeout(
    error,
    'upstream Incus request timed out before response headers',
  ));
  assert.equal(req.destroyedByDeadline, true);
  assert.deepEqual(timers.map(({ cleared }) => cleared), [true, true]);
  timers[1].callback();
  assert.equal(req.destroyCalls, 1);
});

test('ordinary request rejects safely when the response body misses the total deadline', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  let onResponse;
  t.mock.method(https, 'request', (_options, callback) => {
    onResponse = callback;
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    headerTimeoutMs: 17,
    totalTimeoutMs: 41,
  });

  const result = request({ method: 'GET', path: '/1.0' });
  onResponse(fakeResponse());
  assert.deepEqual(timers.map(({ delay }) => delay), [17, 41]);
  assert.equal(timers[0].cleared, true);
  assert.equal(timers[1].cleared, false);
  timers[1].callback();

  await assert.rejects(result, (error) => assertSafeTimeout(
    error,
    'upstream Incus request timed out before completion',
  ));
  assert.equal(req.destroyedByDeadline, true);
  assert.deepEqual(timers.map(({ cleared }) => cleared), [true, true]);
});

test('response headers deactivate an already queued header deadline before the body ends', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  let onResponse;
  t.mock.method(https, 'request', (_options, callback) => {
    onResponse = callback;
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    headerTimeoutMs: 17,
    totalTimeoutMs: 41,
  });

  const outcome = request({ method: 'GET', path: '/1.0' }).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  const response = fakeResponse();
  onResponse(response);
  assert.equal(timers[0].cleared, true);
  assert.equal(timers[1].cleared, false);

  timers[0].callback();
  assert.equal(req.destroyCalls, 0);
  assert.equal(timers[1].cleared, false);
  response.emit('data', '{"metadata":"ready"}');
  response.emit('end');

  assert.deepEqual(await outcome, {
    value: {
      statusCode: 200,
      json: { metadata: 'ready' },
      raw: '{"metadata":"ready"}',
      headers: { 'content-type': 'application/json' },
    },
  });
  assert.equal(timers[1].cleared, true);
});

test('ordinary request uses default deadlines and clears them after success', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  let onResponse;
  let timersAtRequest;
  t.mock.method(https, 'request', (_options, callback) => {
    timersAtRequest = timers.map(({ delay }) => delay);
    onResponse = callback;
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
  });

  const result = request({ method: 'GET', path: '/1.0' });
  assert.deepEqual(timersAtRequest, [8000, 30000]);
  assert.deepEqual(timers.map(({ delay }) => delay), [8000, 30000]);
  const response = fakeResponse();
  onResponse(response);
  response.emit('data', '{"metadata":"ready"}');
  response.emit('end');

  assert.deepEqual(await result, {
    statusCode: 200,
    json: { metadata: 'ready' },
    raw: '{"metadata":"ready"}',
    headers: { 'content-type': 'application/json' },
  });
  assert.deepEqual(timers.map(({ cleared }) => cleared), [true, true]);
  timers[0].callback();
  timers[1].callback();
  assert.equal(req.destroyedByDeadline, false);
});

test('ordinary request clears both deadlines after a request error', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  t.mock.method(https, 'request', () => req);
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
  });

  const result = request({ method: 'GET', path: '/1.0' });
  req.emit('error', new Error('connection reset'));

  await assert.rejects(result, /cannot reach Incus server: connection reset/);
  assert.deepEqual(timers.map(({ cleared }) => cleared), [true, true]);
});

test('ordinary request preserves certificate pinning and clears deadlines on mismatch', async (t) => {
  const timers = installFakeTimers(t);
  const req = fakeRequest();
  let onResponse;
  let requestOptions;
  t.mock.method(https, 'request', (options, callback) => {
    requestOptions = options;
    onResponse = callback;
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
  });

  const result = request({ method: 'GET', path: '/1.0' });
  const response = fakeResponse({ fingerprint: 'DD:EE:FF' });
  onResponse(response);

  await assert.rejects(
    result,
    /server certificate fingerprint mismatch — check the pinned fingerprint for this server/,
  );
  assert.equal(response.destroyed, true);
  assert.equal(requestOptions.rejectUnauthorized, false);
  assert.equal(requestOptions.agent.keepAlive, false);
  assert.deepEqual(timers.map(({ cleared }) => cleared), [true, true]);
});

test('generic Incus operation waits can receive delayed headers and bodies without ordinary deadlines', async (t) => {
  const timers = installFakeTimers(t);
  const pending = [];
  t.mock.method(https, 'request', (options, callback) => {
    const req = fakeRequest();
    pending.push({ options, callback, req });
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    headerTimeoutMs: 17,
    totalTimeoutMs: 41,
  });
  const client = createIncusClient({ request });

  const action = client.instanceAction('web', 'start');
  assert.deepEqual(timers.map(({ delay }) => delay), [17, 41]);
  const initialResponse = fakeResponse({ statusCode: 202 });
  pending[0].callback(initialResponse);
  emitJson(initialResponse, { type: 'async', operation: '/1.0/operations/op1' });
  await settle();

  assert.equal(pending.length, 2);
  assert.equal(pending[1].options.path, '/1.0/operations/op1/wait');
  assert.deepEqual(timers.map(({ delay }) => delay), [17, 41]);
  timers.forEach(({ callback }) => callback());
  assert.equal(pending[1].req.destroyCalls, 0);

  const waitResponse = fakeResponse();
  pending[1].callback(waitResponse);
  timers.forEach(({ callback }) => callback());
  assert.equal(pending[1].req.destroyCalls, 0);
  emitJson(waitResponse, { type: 'sync', metadata: { status_code: 200, status: 'Success' } });

  assert.equal((await action).status, 'Success');
});

test('bounded exec operation wait has transport deadlines beyond its server-side timeout', async (t) => {
  const timers = installFakeTimers(t);
  const pending = [];
  t.mock.method(https, 'request', (options, callback) => {
    const req = fakeRequest();
    pending.push({ options, callback, req });
    return req;
  });
  const request = createHttpsTransport({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    headerTimeoutMs: 17,
    totalTimeoutMs: 41,
  });
  const client = createIncusClient({ request });

  const exec = client.execNonInteractive('web', ['true']);
  assert.deepEqual(timers.map(({ delay }) => delay), [17, 41]);
  const initialResponse = fakeResponse({ statusCode: 202 });
  pending[0].callback(initialResponse);
  emitJson(initialResponse, { type: 'async', operation: '/1.0/operations/op2' });
  await settle();

  assert.equal(pending[1].options.path, '/1.0/operations/op2/wait?timeout=30');
  const waitDeadlines = timers.slice(2).map(({ delay }) => delay);
  assert.equal(waitDeadlines.length, 2);
  assert.equal(waitDeadlines.every((delay) => delay > 30_000), true);
  const waitResponse = fakeResponse();
  pending[1].callback(waitResponse);
  emitJson(waitResponse, {
    type: 'sync',
    metadata: { status_code: 200, status: 'Success', metadata: { return: 0 } },
  });

  assert.deepEqual(await exec, { returnCode: 0, stdout: '' });
});

test('openPinnedStream retains its 600000 ms socket timeout', async (t) => {
  const req = fakeRequest();
  let onResponse;
  let socketTimeout;
  req.setTimeout = (delay) => { socketTimeout = delay; };
  t.mock.method(https, 'request', (_options, callback) => {
    onResponse = callback;
    return req;
  });

  const result = openPinnedStream({
    apiUrl: API_URL,
    fingerprint: FINGERPRINT,
    clientCert: 'cert',
    clientKey: 'key',
    path: '/1.0/instances/web/backups/backup/export',
  });
  const response = fakeResponse();
  onResponse(response);

  assert.equal(await result, response);
  assert.equal(socketTimeout, 600000);
});

test('conditional snapshot writes forward If-Match through the real transport',async t=>{
  const req=fakeRequest(),response=fakeResponse();let options;
  t.mock.method(https,'request',(o,callback)=>{options=o;queueMicrotask(()=>{callback(response);emitJson(response,{type:'sync',metadata:{}});});return req;});
  const request=createHttpsTransport({apiUrl:API_URL,fingerprint:FINGERPRINT,clientCert:'cert',clientKey:'key'});
  await request({method:'PUT',path:'/1.0/instances/web/snapshots/snap0',body:{expires_at:'0001-01-01T00:00:00Z'},ifMatch:'"snapshot-version"'});
  assert.equal(options.headers['if-match'],'"snapshot-version"');
});
