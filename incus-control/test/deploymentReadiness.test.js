import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readinessCommand, validateReadinessCheck, parseReadinessResult } from '../lib/deploymentReadiness.js';
import { makeApp, loggedInAgent } from './_agent.js';
const check = { scheme: 'http', port: 80, path: '/health', statuses: [200] };
test('readiness checks accept only loopback HTTP parameters and emit a fixed argument vector', () => {
  for (const invalid of [{ ...check, host: 'metadata.internal' }, { ...check, path: '//elsewhere' }, { ...check, path: '/\r\nX: y' }, { ...check, port: '80;id' }, { ...check, statuses: [500] }]) assert.throws(() => validateReadinessCheck(invalid));
  const command = readinessCommand(check); assert.equal(command[0], 'python3'); assert.equal(command[1], '-c'); assert.deepEqual(JSON.parse(command[3]), check);
  assert.match(command[2], /127\.0\.0\.1/); assert.doesNotMatch(command[2], /shell=True/);
});
test('readiness output cannot expose raw guest logs, credentials or arbitrary result fields', () => {
  const result = parseReadinessResult({ returnCode: 0, stdout: JSON.stringify({ setup: 'failed', service: 'not-configured', errorCount: 2, secret: 'password' }) });
  assert.deepEqual(result, { setup: 'failed', service: 'not-configured', errorCount: 2 });
  assert.throws(() => parseReadinessResult({ returnCode: 1, stdout: 'password' }));
});
test('guest readiness is operator-only, validates input before executing, and refuses stopped instances', async () => {
  let calls = 0, status = 'Running';
  const { app } = await makeApp({ users: [{ username: 'viewer', role: 'viewer' }], clientFactory: () => ({ getInstance: async () => ({ status }), execNonInteractive: async () => { calls++; return { returnCode: 0, stdout: '{"setup":"complete","service":"responding","httpStatus":200}' }; } }) });
  const admin = await loggedInAgent(app);
  const server = (await admin.post('/api/servers').send({ name: 'test', apiUrl: 'https://example:8443', fingerprint: 'aa' })).body;
  const url = `/api/servers/${server.id}/instances/test/readiness`;
  const viewer = await loggedInAgent(app, 'pw', 'viewer'); assert.equal((await viewer.post(url).send({ check })).status, 403);
  assert.equal((await admin.post(url).send({ check: { ...check, host: 'other' } })).status, 400); assert.equal(calls, 0);
  const result = await admin.post(url).send({ check }); assert.equal(result.status, 200); assert.equal(result.body.setup, 'complete'); assert.equal(calls, 1);
  status = 'Stopped'; assert.equal((await admin.post(url).send({ check })).status, 409); assert.equal(calls, 1);
});
