// SSH key handling: the runner's own key pair, host key scanning and fingerprints.
// Every external command goes through execFile (never a shell string).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { mkdir, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';

const realExecFile = promisify(execFile);

export const KEY_COMMENT = 'anvilonix-hosts';
export const HOST_KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// OpenSSH's SHA256 fingerprint: base64 of the SHA-256 of the key blob, without padding.
export function fingerprintOf(base64Key) {
  if (typeof base64Key !== 'string' || !BASE64.test(base64Key)) throw new Error('invalid key data');
  const digest = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}

// Generates the runner's ed25519 key pair on first use; afterwards only reads it. The
// private key stays in `dir` (mode 0700); callers only ever get the public half.
export async function ensureKeyPair(dir, { execFileFn = realExecFile } = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const privateKeyPath = join(dir, 'id_ed25519');
  try {
    await access(privateKeyPath);
  } catch {
    await execFileFn('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', KEY_COMMENT, '-f', privateKeyPath], { timeout: 15000 });
  }
  const publicKey = (await readFile(`${privateKeyPath}.pub`, 'utf8')).trim();
  const [type, data] = publicKey.split(/\s+/);
  if (type !== 'ssh-ed25519') throw new Error('unexpected runner key type');
  return { privateKeyPath, publicKey: `${type} ${data} ${KEY_COMMENT}`, fingerprint: fingerprintOf(data) };
}

// A hostname, IPv4 address or bare IPv6 address. Never starts with "-", so it can't be
// read as a command-line option.
export function validAddress(address) {
  if (typeof address !== 'string' || address.length > 253) return false;
  if (/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(address)) return true;
  return /^[0-9A-Fa-f:]+$/.test(address) && (address.match(/:/g) || []).length >= 2;
}

// The address hosts see the runner connect from: an address or a CIDR range.
export function validSourceAddress(value) {
  if (typeof value !== 'string') return false;
  const [address, prefix, extra] = value.split('/');
  if (extra !== undefined || !validAddress(address)) return false;
  return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= 128);
}

export const validPort =(port) => Number.isInteger(port) && port >= 1 && port <= 65535;

// Parses `ssh-keyscan` output into the key types this runner accepts.
export function parseKeyscan(stdout) {
  const keys = [];
  for (const line of String(stdout || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [, type, data] = trimmed.split(/\s+/);
    if (!HOST_KEY_TYPES.includes(type) || !BASE64.test(data || '')) continue;
    if (keys.some((k) => k.type === type)) continue;
    keys.push({ type, key: data, fingerprint: fingerprintOf(data) });
  }
  return keys;
}

export async function keyscan(address, port, { execFileFn = realExecFile } = {}) {
  if (!validAddress(address) || !validPort(port)) throw Object.assign(new Error('invalid address or port'), { status: 400 });
  let stdout = '';
  try {
    ({ stdout } = await execFileFn('ssh-keyscan', ['-T', '5', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', address], { timeout: 20000 }));
  } catch (err) {
    stdout = err.stdout || '';
  }
  const keys = parseKeyscan(stdout);
  if (!keys.length) throw Object.assign(new Error(`no SSH host key received from ${address}:${port}`), { status: 502 });
  return keys;
}

// One known_hosts line, in the bracketed form OpenSSH uses for non-default ports.
export function knownHostsLine({ address, port, hostKey }) {
  const host = port === 22 ? address : `[${address}]:${port}`;
  return `${host} ${hostKey.type} ${hostKey.key}`;
}

// The script an administrator runs once on each Incus host. It creates the dedicated user,
// installs the runner's public key (limited to the runner's address when known) and grants
// the passwordless sudo Ansible `become` needs.
export function setupScript(publicKey, sourceAddress) {
  const options = ['no-agent-forwarding', 'no-port-forwarding', 'no-X11-forwarding'];
  if (sourceAddress) options.unshift(`from="${sourceAddress}"`);
  return [
    "sudo sh -eu <<'ANVILONIX'",
    'id anvilonix-hosts >/dev/null 2>&1 || useradd --system --create-home --shell /bin/bash anvilonix-hosts',
    "usermod -p '*' anvilonix-hosts",
    'home=$(getent passwd anvilonix-hosts | cut -d: -f6)',
    'install -d -m 700 -o anvilonix-hosts -g anvilonix-hosts "$home/.ssh"',
    `printf '%s\\n' '${options.join(',')} ${publicKey}' > "$home/.ssh/authorized_keys"`,
    'chown anvilonix-hosts:anvilonix-hosts "$home/.ssh/authorized_keys"',
    'chmod 600 "$home/.ssh/authorized_keys"',
    "echo 'anvilonix-hosts ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/anvilonix-hosts",
    'chmod 440 /etc/sudoers.d/anvilonix-hosts',
    'visudo -cf /etc/sudoers.d/anvilonix-hosts',
    'ANVILONIX',
  ].join('\n');
}
