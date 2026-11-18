import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSimulate, parsePolicy, parseIncus, hostResult, failuresFromLog, createScanner } from '../lib/scan.js';
import { createInventory, STANDALONE } from '../lib/inventory.js';
import { createRuns } from '../lib/runs.js';
import { fakeAnsible, rawScan } from './helpers.js';

const hostKey = { type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:x' };

test('parsers read apt, apt-cache and incus output', () => {
  assert.deepEqual(parseSimulate(rawScan({ pending: 4, security: 2 }).simulate), { pending: 4, security: 2 });
  assert.deepEqual(parseSimulate('Inst a [1] (2 Ubuntu:24.04/noble-security [amd64])\nInst b [1] (2 Ubuntu:24.04/noble-updates [amd64])'), { pending: 2, security: 1 });
  assert.deepEqual(parsePolicy(rawScan().policy), { installed: '1:6.18-debian12-202611', candidate: '1:6.19-debian12-202611', zabbly: true });
  assert.deepEqual(parsePolicy('incus:\n  Installed: (none)\n  Candidate: 6.0.0-1\n'), { installed: null, candidate: '6.0.0-1', zabbly: false });
  assert.deepEqual(parseIncus('not json'), { serverName: null, version: null, clustered: null });
  assert.deepEqual(parseIncus({ environment: { server_name: 'incus1', server_version: '6.18', server_clustered: false } }), { serverName: 'incus1', version: '6.18', clustered: false });
  assert.deepEqual(parseIncus(''), { serverName: null, version: null, clustered: null });
});

test('hostResult checks the member name, except for a standalone server', () => {
  const r = hostResult(rawScan({ serverName: 'incus1', reboot: true }), { member: 'incus1' }, 'T');
  assert.equal(r.memberMatches, true);
  assert.equal(r.rebootRequired, true);
  assert.equal(r.uptimeSeconds, 86401);
  assert.equal(r.incus.running, '6.18');
  assert.equal(hostResult(rawScan({ serverName: 'incus2' }), { member: 'incus1' }, 'T').memberMatches, false);
  assert.equal(hostResult(rawScan(), { member: STANDALONE }, 'T').memberMatches, null);
});

test('failuresFromLog keeps Ansible\'s reason per host', () => {
  const f = failuresFromLog('fatal: [h0]: UNREACHABLE! => {"changed": false, "msg": "Failed to connect to the host via ssh: Host key verification failed.", "unreachable": true}\nfatal: [h1]: FAILED! => {"msg": "Missing sudo password"}\nfatal: [h2]: FAILED! => not json\nfatal: [h3 -> localhost]: UNREACHABLE! => {"msg": "Failed to create temporary directory."}');
  assert.equal(f.h3, 'Failed to create temporary directory.');
  assert.equal(f.h0, 'The host key changed since it was pinned. Check the host, then remove it here and set it up again.');
  assert.equal(f.h1, 'sudo asked for a password. Run the setup script on this host.');
  assert.equal(failuresFromLog('fatal: [h0]: UNREACHABLE! => {"msg": "Failed to connect to the host via ssh: anvilonix-hosts@h: Permission denied (publickey,password)."}').h0, 'SSH refused the runner key. Run the setup script on this host.');
  assert.equal(failuresFromLog('fatal: [h0]: UNREACHABLE! => {"msg": "Failed to connect to the host via ssh: ssh: connect to host 10.0.0.9 port 22: No route to host"}').h0, 'Cannot reach the host over SSH: ssh: connect to host 10.0.0.9 port 22: No route to host');
  assert.equal(f.h2, 'a scan task failed');
});

async function setup(t, perAlias) {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inventory = createInventory(join(dir, 'inventory.json'));
  const ansible = fakeAnsible(perAlias);
  const runs = createRuns({ dir: join(dir, 'runs'), spawnFn: ansible.fn });
  const scanner = createScanner({ inventory, runs, key: { privateKeyPath: join(dir, 'ssh', 'id_ed25519') }, dataDir: dir, clock: () => Date.parse('2026-11-18T12:00:00Z') });
  return { dir, inventory, runs, scanner, ansible };
}

test('scan runs the fixed playbook with pinned host keys and records each host\'s result', async (t) => {
  const { dir, inventory, scanner, ansible } = await setup(t, (address) => (address === '10.0.0.2'
    ? { fatal: 'UNREACHABLE! => {"msg": "Failed to connect to the host via ssh: Connection refused"}' }
    : rawScan({ serverName: 'incus1', pending: 5, security: 2 })));
  await inventory.put({ connection: 'srv-a', member: 'incus1', address: '10.0.0.1', port: 22, hostKey });
  await inventory.put({ connection: 'srv-a', member: 'incus2', address: '10.0.0.2', port: 2222, hostKey: { ...hostKey, key: 'BBBB' } });
  const { run, results } = await scanner.scan({ connection: 'srv-a', user: 'alice' });
  assert.equal(run.status, 'failed');
  assert.equal(run.user, 'alice');
  assert.deepEqual(results['srv-a'].incus1.packages, { pending: 5, security: 2 });
  assert.equal(results['srv-a'].incus1.memberMatches, true);
  assert.deepEqual({ ok: results['srv-a'].incus2.ok, error: results['srv-a'].incus2.error }, { ok: false, error: 'Cannot reach the host over SSH: Connection refused' });
  // Fixed playbook, dedicated user, strict checking against a known_hosts built from the inventory.
  const { args, opts } = ansible.calls[0];
  assert.equal(args.at(-1).endsWith('playbooks/scan.yml'), true);
  assert.equal(args[args.indexOf('-u') + 1], 'anvilonix-hosts');
  assert.match(args[args.indexOf('--ssh-common-args') + 1], /StrictHostKeyChecking=yes/);
  assert.equal(opts.env.ANSIBLE_HOST_KEY_CHECKING, 'True');
  assert.equal(await readFile(join(dir, 'ssh', 'known_hosts'), 'utf8'), '10.0.0.1 ssh-ed25519 AAAA\n[10.0.0.2]:2222 ssh-ed25519 BBBB\n');
  assert.equal((await stat(join(dir, 'ssh', 'known_hosts'))).mode & 0o777, 0o600);
  // Results persist and the temporary work directory is gone.
  assert.equal((await scanner.results())['srv-a'].incus1.checkedAt, '2026-11-18T12:00:00.000Z');
  await assert.rejects(() => stat(opts.cwd), /ENOENT/);
});

test('scan can target one member, refuses when nothing is set up, and forget drops results', async (t) => {
  const { inventory, scanner, ansible } = await setup(t, () => rawScan());
  await assert.rejects(() => scanner.scan({}), (e) => e.status === 404);
  await inventory.put({ connection: 'srv-a', member: 'incus1', address: '10.0.0.1', port: 22, hostKey });
  await inventory.put({ connection: 'srv-a', member: 'incus2', address: '10.0.0.2', port: 22, hostKey });
  await scanner.scan({ connection: 'srv-a', member: 'incus2' });
  const inv = ansible.calls[0].args[ansible.calls[0].args.indexOf('-i') + 1];
  assert.ok(inv);
  assert.deepEqual(Object.keys((await scanner.results())['srv-a']), ['incus2']);
  await scanner.forget('srv-a', 'incus2');
  assert.deepEqual(await scanner.results(), {});
});

test('hostResult reports held Incus packages only', () => {
  const r = hostResult({ ...rawScan(), held: ['incus', 'incus-base', 'linux-image-generic', 'bad name'] }, { member: 'incus1' }, 'T');
  assert.deepEqual(r.incus.held, ['incus', 'incus-base']);
  assert.deepEqual(hostResult(rawScan(), { member: 'incus1' }, 'T').incus.held, []);
});
