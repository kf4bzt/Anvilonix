// Runs playbooks/scan.yml against mapped hosts and keeps the latest result for each.
import { mkdtemp, readFile, writeFile, rm, mkdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownHostsLine } from './sshKeys.js';
import { STANDALONE } from './inventory.js';

export const PLAYBOOK_DIR = fileURLToPath(new URL('../playbooks/', import.meta.url));
export const SSH_USER = 'anvilonix-hosts';
const text = (v, max = 256) => (typeof v === 'string' ? v.trim().slice(0, max) : null);

// `apt-get -s dist-upgrade`: one "Inst" line per package to install or upgrade. Security
// updates come from a "-security" suite (Debian and Ubuntu both name them that way).
export function parseSimulate(stdout) {
  const lines = String(stdout || '').split('\n').filter((l) => l.startsWith('Inst '));
  return { pending: lines.length, security: lines.filter((l) => /-security\b|Debian-Security/i.test(l)).length };
}

// `apt-cache policy incus`: installed and candidate versions, and whether the Zabbly
// repository is one of the package's sources.
export function parsePolicy(stdout) {
  const s = String(stdout || '');
  const field = (name) => {
    const m = s.match(new RegExp(`^\\s*${name}:\\s*(\\S+)`, 'm'));
    return m && m[1] !== '(none)' ? text(m[1], 128) : null;
  };
  return { installed: field('Installed'), candidate: field('Candidate'), zabbly: /pkgs\.zabbly\.com/.test(s) };
}

// Ansible turns a templated value that looks like JSON into an object, so the playbook may
// hand over `incus query /1.0` output either parsed or as text.
export function parseIncus(output) {
  try {
    const env = (typeof output === 'string' ? JSON.parse(output) : output)?.environment || {};
    return { serverName: text(env.server_name, 128), version: text(env.server_version, 64), clustered: typeof env.server_clustered === 'boolean' ? env.server_clustered : null };
  } catch {
    return { serverName: null, version: null, clustered: null };
  }
}

export function hostResult(raw, host, checkedAt) {
  const incus = parseIncus(raw.incus);
  const uptime = Number.parseFloat(String(raw.uptime || '').split(/\s+/)[0]);
  return {
    checkedAt, ok: true, error: null,
    packages: parseSimulate(raw.simulate),
    rebootRequired: raw.rebootRequired === true || raw.rebootRequired === 'True' || raw.rebootRequired === 'true',
    incus: { ...parsePolicy(raw.policy), running: incus.version },
    kernel: text(raw.kernel, 128),
    uptimeSeconds: Number.isFinite(uptime) ? Math.round(uptime) : null,
    serverName: incus.serverName,
    // A clustered host must report the member name it is mapped to; a standalone entry
    // has no member name to compare.
    memberMatches: host.member === STANDALONE ? null : incus.serverName === host.member,
  };
}

// Plain guidance for the SSH and sudo failures an administrator can fix; anything else is
// passed through, shortened.
export function explainFailure(msg) {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(msg)) return 'The host key changed since it was pinned. Check the host, then remove it here and set it up again.';
  if (/Permission denied \(publickey/i.test(msg)) return 'SSH refused the runner key. Run the setup script on this host.';
  if (/Missing sudo password|a password is required|sudo: a terminal is required/i.test(msg)) return 'sudo asked for a password. Run the setup script on this host.';
  if (/Connection timed out|No route to host|Connection refused|Could not resolve hostname/i.test(msg)) return `Cannot reach the host over SSH: ${msg.replace(/^Failed to connect to the host via ssh:\s*/i, '').split('\n')[0].slice(0, 200)}`;
  return msg.split('\n')[0].slice(0, 300);
}

// Ansible's failure line for one host: `fatal: [h0]: UNREACHABLE! => {"msg": "..."}`, or
// `fatal: [h0 -> localhost]: ...` for a step delegated to the runner.
export function failuresFromLog(log) {
  const failures = {};
  for (const line of String(log || '').split('\n')) {
    const m = line.match(/^fatal: \[(h\d+)(?: -> [^\]]+)?\]: (UNREACHABLE|FAILED)! => (.*)$/);
    if (!m || failures[m[1]]) continue;
    let msg = m[2] === 'UNREACHABLE' ? 'host unreachable' : 'a scan task failed';
    try {
      const detail = JSON.parse(m[3]);
      msg = explainFailure(String(detail.msg || detail.stderr || msg).trim() || msg);
    } catch { /* keep the generic message */ }
    failures[m[1]] = msg;
  }
  return failures;
}

export function createScanner({ inventory, runs, key, dataDir, clock = Date.now, readFileFn = readFile }) {
  const resultsPath = join(dataDir, 'scan.json');
  const knownHostsPath = join(dataDir, 'ssh', 'known_hosts');

  async function results() {
    try { return JSON.parse(await readFile(resultsPath, 'utf8')); } catch (err) { if (err.code === 'ENOENT') return {}; throw err; }
  }
  async function saveResults(updates) {
    const all = await results();
    for (const [connection, members] of Object.entries(updates)) all[connection] = { ...(all[connection] || {}), ...members };
    await mkdir(dirname(resultsPath), { recursive: true });
    await writeFile(`${resultsPath}.tmp`, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    await rename(`${resultsPath}.tmp`, resultsPath);
  }
  // Drops results for hosts that are no longer in the inventory.
  async function forget(connection, member) {
    const all = await results();
    if (!all[connection]?.[member]) return;
    delete all[connection][member];
    if (!Object.keys(all[connection]).length) delete all[connection];
    await writeFile(`${resultsPath}.tmp`, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    await rename(`${resultsPath}.tmp`, resultsPath);
  }

  // Scans every mapped host, or only those matching `connection` (and `member`).
  async function scan({ connection, member, user } = {}) {
    const hosts = (await inventory.list()).filter((h) => (!connection || h.connection === connection) && (!member || h.member === member));
    if (!hosts.length) throw Object.assign(new Error('no hosts are set up for this scan'), { status: 404 });

    // known_hosts is rebuilt from the inventory for every run, so only reviewed keys count.
    const all = await inventory.list();
    await mkdir(dirname(knownHostsPath), { recursive: true, mode: 0o700 });
    await writeFile(knownHostsPath, `${all.map(knownHostsLine).join('\n')}\n`, { mode: 0o600 });

    const work = await mkdtemp(join(tmpdir(), 'anvilonix-scan-'));
    try {
      const outDir = join(work, 'out');
      await mkdir(outDir);
      const aliases = hosts.map((h, i) => ({ alias: `h${i}`, host: h }));
      const inventoryPath = join(work, 'inventory.ini');
      await writeFile(inventoryPath, `[targets]\n${aliases.map(({ alias, host }) => `${alias} ansible_host=${host.address} ansible_port=${host.port}`).join('\n')}\n`);
      const sshArgs = `-o UserKnownHostsFile=${knownHostsPath} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes`;
      const target = connection ? `${connection}${member ? `/${member}` : ''}` : 'all';
      const { run, done } = await runs.start({
        kind: 'scan', target, user,
        cmd: 'ansible-playbook',
        args: ['-i', inventoryPath, '-u', SSH_USER, '--private-key', key.privateKeyPath, '-f', '10', '--ssh-common-args', sshArgs,
          '-e', JSON.stringify({ anvilonix_output_dir: outDir }), join(PLAYBOOK_DIR, 'scan.yml')],
        env: { HOME: work, ANSIBLE_HOME: join(work, '.ansible'), ANSIBLE_LOCAL_TEMP: join(work, '.ansible', 'tmp'), ANSIBLE_HOST_KEY_CHECKING: 'True', ANSIBLE_RETRY_FILES_ENABLED: 'False', ANSIBLE_NOCOLOR: '1' },
        cwd: work,
        timeoutMs: 300000,
      });
      const final = await done;
      const failures = failuresFromLog(await runs.log(run.id));
      const checkedAt = new Date(clock()).toISOString();
      const updates = {};
      for (const { alias, host } of aliases) {
        let entry;
        try {
          entry = hostResult(JSON.parse(await readFileFn(join(outDir, `${alias}.json`), 'utf8')), host, checkedAt);
        } catch {
          entry = { checkedAt, ok: false, error: failures[alias] || (final.status === 'timed-out' ? 'scan timed out' : 'host did not report; see the scan log') };
        }
        (updates[host.connection] ||= {})[host.member] = { ...entry, runId: run.id };
      }
      await saveResults(updates);
      return { run: final, results: updates };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  return { scan, results, forget };
}
