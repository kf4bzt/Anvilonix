import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fingerprintOf, ensureKeyPair, parseKeyscan, keyscan, knownHostsLine, validAddress, validSourceAddress, setupScript } from '../lib/sshKeys.js';

const hasSshKeygen = (() => { try { execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' }); return true; } catch (e) { return e.status !== undefined && e.code !== 'ENOENT'; } })();

test('ensureKeyPair generates an ed25519 key once, keeps the private key 0600 and matches ssh-keygen\'s fingerprint', { skip: !hasSshKeygen }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = await ensureKeyPair(join(dir, 'ssh'));
  assert.match(first.publicKey, /^ssh-ed25519 \S+ anvilonix-hosts$/);
  assert.equal((await stat(first.privateKeyPath)).mode & 0o777, 0o600);
  const reported = execFileSync('ssh-keygen', ['-lf', `${first.privateKeyPath}.pub`], { encoding: 'utf8' }).split(' ')[1];
  assert.equal(first.fingerprint, reported);
  const again = await ensureKeyPair(join(dir, 'ssh'));
  assert.equal(again.publicKey, first.publicKey);
});

test('fingerprintOf rejects non-base64 data', () => {
  assert.throws(() => fingerprintOf('not base64!'), /invalid key data/);
});

test('parseKeyscan keeps one key per accepted type and skips comments and junk', () => {
  const blob = Buffer.from('fake-key').toString('base64');
  const keys = parseKeyscan(`# host:22 SSH-2.0\nhost ssh-ed25519 ${blob}\nhost ssh-ed25519 ${blob}\nhost ssh-dss ${blob}\nhost ssh-rsa !!\nhost ecdsa-sha2-nistp256 ${blob}\n`);
  assert.deepEqual(keys.map((k) => k.type), ['ssh-ed25519', 'ecdsa-sha2-nistp256']);
  assert.equal(keys[0].fingerprint, fingerprintOf(blob));
});

test('keyscan validates input before running ssh-keyscan and reports hosts with no keys', async () => {
  let called = false;
  await assert.rejects(() => keyscan('-oProxyCommand=x', 22, { execFileFn: async () => { called = true; } }), /invalid address/);
  assert.equal(called, false);
  await assert.rejects(() => keyscan('host.lan', 22, { execFileFn: async () => ({ stdout: '' }) }), (e) => e.status === 502);
  const blob = Buffer.from('k').toString('base64');
  let args;
  const keys = await keyscan('host.lan', 2222, { execFileFn: async (_c, a) => { args = a; return { stdout: `[host.lan]:2222 ssh-ed25519 ${blob}\n` }; } });
  assert.deepEqual(args.slice(-1), ['host.lan']);
  assert.ok(args.includes('2222'));
  assert.equal(keys.length, 1);
});

test('addresses: host names, IPv4 and IPv6 pass; options, spaces and quotes do not', () => {
  for (const ok of ['incus1', 'incus-1.lab.example', '192.168.1.10', 'fd00::10']) assert.equal(validAddress(ok), true, ok);
  for (const bad of ['-oX', 'a b', 'a"b', '', 'host;rm', 'x'.repeat(254)]) assert.equal(validAddress(bad), false, bad);
  assert.equal(validSourceAddress('192.168.1.223'), true);
  assert.equal(validSourceAddress('192.168.1.0/24'), true);
  assert.equal(validSourceAddress('192.168.1.0/24/1'), false);
  assert.equal(validSourceAddress('x"y'), false);
});

test('knownHostsLine brackets non-default ports', () => {
  const hostKey = { type: 'ssh-ed25519', key: 'AAAA' };
  assert.equal(knownHostsLine({ address: 'h', port: 22, hostKey }), 'h ssh-ed25519 AAAA');
  assert.equal(knownHostsLine({ address: 'h', port: 2222, hostKey }), '[h]:2222 ssh-ed25519 AAAA');
});

test('setupScript limits the key to the source address when one is set, and is valid sh', { skip: !hasSshKeygen }, async (t) => {
  const withFrom = setupScript('ssh-ed25519 AAAA anvilonix-hosts', '192.168.1.223');
  assert.match(withFrom, /from="192\.168\.1\.223",no-agent-forwarding,no-port-forwarding,no-X11-forwarding ssh-ed25519 AAAA anvilonix-hosts/);
  assert.match(withFrom, /NOPASSWD: ALL/);
  assert.doesNotMatch(setupScript('ssh-ed25519 AAAA anvilonix-hosts', null), /from=/);
  // Run the inner script with a fake root: it must produce the exact authorized_keys line.
  const dir = await mkdtemp(join(tmpdir(), 'hosts-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inner = withFrom.split('\n').slice(1, -1).join('\n')
    .replace(/^id anvilonix-hosts.*$/m, ':').replace(/^usermod.*$/m, ':')
    .replace('home=$(getent passwd anvilonix-hosts | cut -d: -f6)', `home=${dir}`)
    .replace(/-o anvilonix-hosts -g anvilonix-hosts /, '').replace(/^chown.*$/m, ':')
    .replace(/\/etc\/sudoers\.d\/anvilonix-hosts/g, join(dir, 'sudoers')).replace(/^visudo.*$/m, ':');
  execFileSync('sh', ['-eu', '-c', inner]);
  assert.equal(await readFile(join(dir, '.ssh', 'authorized_keys'), 'utf8'), 'from="192.168.1.223",no-agent-forwarding,no-port-forwarding,no-X11-forwarding ssh-ed25519 AAAA anvilonix-hosts\n');
});
