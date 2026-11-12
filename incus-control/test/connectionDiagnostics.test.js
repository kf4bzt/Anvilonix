import test from 'node:test';
import assert from 'node:assert/strict';
import { runConnectionDiagnostics, classifyConnectionError } from '../lib/connectionDiagnostics.js';
import { formatConnectionReport } from '../public/connectionDoctor.js';

const reply = 'incus-control-connection-ok\n';
function client(overrides = {}) {
  return {
    serverInfo: async () => ({ auth: 'trusted', environment: { secret: 'SECRET' } }),
    getInstance: async name => ({ name, status: 'Running', type: 'virtual-machine', config: { 'image.os': 'ubuntu', secret: 'SECRET' } }),
    execNonInteractive: async () => ({ returnCode: 0, stdout: reply }), ...overrides,
  };
}
const run = (c, options = {}) => runConnectionDiagnostics({ server: { apiUrl: 'https://private.invalid', secret: 'SECRET' },
  instanceName: 'vm', clientFactory: async () => c, ...options });
const stage = (report, id) => report.stages.find(item => item.id === id);

test('running guest gets a fixed read-only probe; interactive console remains untested', async () => {
  const calls = [];
  const report = await run(client({ execNonInteractive: async (name, command) => { calls.push([name, command]); return { returnCode: 0, stdout: reply }; } }));
  assert.deepEqual(calls, [['vm', ['/bin/sh', '-c', "printf 'incus-control-connection-ok\\n'"]]]);
  assert.equal(stage(report, 'guest').status, 'passed');
  assert.equal(stage(report, 'interactive-console').status, 'skipped');
  assert.equal(report.stages.length, 5);
  const exported = formatConnectionReport({ ...report, version: '0.2.0-alpha.46' });
  assert.ok(!exported.includes('SECRET') && !exported.includes('private.invalid'));
  assert.ok(!exported.includes(reply.trim()), 'guest output is not included');
});

test('certificate failures stop dependent probes without leaking errors or saved settings', async () => {
  let reads = 0;
  const report = await run(client({ serverInfo: async () => { throw new Error('certificate fingerprint mismatch SECRET https://private.invalid'); }, getInstance: async () => { reads++; } }));
  assert.equal(stage(report, 'incus-api').code, 'certificate_mismatch');
  assert.equal(stage(report, 'guest').status, 'skipped');
  assert.equal(reads, 0);
  assert.ok(!JSON.stringify(report).includes('SECRET'));
  assert.ok(!JSON.stringify(report).includes('private.invalid'));
});

test('an HTTP authorization denial is separated from transport reachability', async () => {
  const report = await run(client({ serverInfo: async () => { throw Object.assign(new Error('SECRET'), { statusCode: 403 }); } }));
  assert.equal(stage(report, 'incus-api').status, 'passed');
  assert.equal(stage(report, 'incus-auth').status, 'failed');
  assert.equal(stage(report, 'incus-auth').code, 'access_denied');
});

test('untrusted clients, stopped guests, changed identity and server-only checks never execute a guest command', async () => {
  let execs = 0;
  const execNonInteractive = async () => { execs++; };
  for (const overrides of [
    { serverInfo: async () => ({ auth: 'untrusted' }) },
    { getInstance: async name => ({ name, status: 'Stopped' }) },
    { getInstance: async () => ({ name: 'different', status: 'Running' }) },
  ]) {
    const report = await run(client({ ...overrides, execNonInteractive }));
    assert.equal(stage(report, 'guest').status, 'skipped');
  }
  const report = await run(client({ execNonInteractive }), { instanceName: undefined });
  assert.equal(stage(report, 'instance').status, 'skipped');
  assert.equal(execs, 0);
});

test('an unavailable agent and a missing shell produce different evidence', async () => {
  const missingAgent = await run(client({ execNonInteractive: async () => { throw new Error("VM agent isn't currently running SECRET"); } }));
  assert.equal(stage(missingAgent, 'guest').code, 'guest_agent_unavailable');
  const missingShell = await run(client({ execNonInteractive: async () => ({ returnCode: 127, stdout: 'SECRET' }) }));
  assert.equal(stage(missingShell, 'guest').code, 'guest_probe_unavailable');
  assert.equal(stage(missingShell, 'guest').status, 'warning');
  assert.ok(!JSON.stringify(missingShell).includes('SECRET'));
});

test('missing trust metadata is unknown until a protected instance read succeeds', async () => {
  const unknown = await run(client({ serverInfo: async () => ({}) }), { instanceName: undefined });
  assert.equal(stage(unknown, 'incus-auth').status, 'warning');
  const proven = await run(client({ serverInfo: async () => ({}) }));
  assert.equal(stage(proven, 'incus-auth').status, 'passed');
});

test('invalid API replies and timeouts cannot be reported as healthy', async () => {
  const invalid = await run(client({ serverInfo: async () => undefined }));
  assert.equal(stage(invalid, 'incus-api').code, 'invalid_api_response');
  const timeout = await run(client({ serverInfo: () => new Promise(() => {}) }), { timeoutMs: 5 });
  assert.equal(stage(timeout, 'incus-api').code, 'timeout');
  assert.equal(stage(timeout, 'guest').status, 'skipped');
});

test('error categories and reports omit raw transport metadata', () => {
  for (const error of [Object.assign(new Error('SECRET'), { code: 'ENOENT' }), new Error('TLS error SECRET'), Object.assign(new Error('SECRET'), { code: 'ECONNREFUSED' })]) {
    assert.ok(!JSON.stringify(classifyConnectionError(error, 'api')).includes('SECRET'));
  }
  const report = formatConnectionReport({ version: 'SECRET', startedAt: 'now', completedAt: 'now',
    apiUrl: 'SECRET', ticket: 'SECRET', stages: [{ label: 'Check', status: 'passed', summary: 'Complete', raw: 'SECRET' }] });
  assert.ok(!report.includes('SECRET'));
});
