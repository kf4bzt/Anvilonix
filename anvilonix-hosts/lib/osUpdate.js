// Rolling OS updates (playbooks/os-update.yml): the plan an administrator reviews, a
// revision that pins the review to what was shown, progress read from the run log, and a
// scan of the connection once the run ends.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { STANDALONE, validConnection } from './inventory.js';
import { prepareRun } from './ansible.js';

const SCAN_MAX_AGE_MS = 24 * 3600 * 1000;
const fail = (status, message) => Object.assign(new Error(message), { status });

// Host states from the playbook's `ANVILONIX host-...` markers.
export function progressFromLog(log, members) {
  const state = Object.fromEntries(members.map((m) => [m, 'pending']));
  let current = null;
  for (const m of String(log || '').matchAll(/"msg": "ANVILONIX host-(start|reboot|done|failed) ([^"]+)"/g)) {
    const [, event, member] = m;
    if (!(member in state)) continue;
    state[member] = { start: 'updating', reboot: 'rebooting', done: 'done', failed: 'failed' }[event];
    current = event === 'start' || event === 'reboot' ? member : current === member ? null : current;
  }
  return { hosts: members.map((member) => ({ member, state: state[member] })), current };
}

export function createOsUpdater({ inventory, runs, scanner, key, dataDir, clock = Date.now, log = console }) {
  const knownHostsPath = join(dataDir, 'ssh', 'known_hosts');
  // Cleanup and the scan after the latest run; settles when both are done.
  let followUp = Promise.resolve();

  // What a review shows, and why it cannot start yet. Every set-up host of the connection
  // is updated; the revision changes when any of them, or its last scan, changes.
  async function plan(connection) {
    if (!validConnection(connection)) throw fail(400, 'Invalid connection');
    const hosts = (await inventory.list()).filter((h) => h.connection === connection);
    if (!hosts.length) throw fail(404, 'No hosts are set up for this connection');
    const results = (await scanner.results())[connection] || {};
    const problems = [];
    const members = hosts.map((h) => {
      const r = results[h.member];
      const label = h.member === STANDALONE ? 'This server' : h.member;
      if (!r) problems.push(`${label} has not been scanned yet. Scan it first.`);
      else if (!r.ok) problems.push(`${label}: the last scan failed (${r.error}). Fix it and scan again.`);
      else if (clock() - Date.parse(r.checkedAt) > SCAN_MAX_AGE_MS) problems.push(`${label} was last scanned more than a day ago. Scan again so the review is current.`);
      else if (r.memberMatches === false) problems.push(`${label} reports itself as ${r.serverName || 'another server'}. Check its address.`);
      return {
        member: h.member, address: h.address, port: h.port, fingerprint: h.hostKey.fingerprint,
        checkedAt: r?.checkedAt || null, pending: r?.packages?.pending ?? null, security: r?.packages?.security ?? null, rebootRequired: r?.rebootRequired ?? null,
      };
    });
    if (!problems.length && members.every((m) => m.pending === 0 && !m.rebootRequired)) problems.push('Every host is up to date and none needs a reboot.');
    const revision = createHash('sha256').update(JSON.stringify({ kind: 'os-update', connection, members })).digest('hex').slice(0, 32);
    return { connection, standalone: hosts.some((h) => h.member === STANDALONE), members, problems, ready: !problems.length, revision };
  }

  async function start({ connection, revision, user }) {
    const current = await plan(connection);
    if (current.revision !== revision) throw fail(409, 'The hosts or their pending updates changed since the review. Review again.');
    if (!current.ready) throw fail(409, current.problems[0]);
    const all = await inventory.list();
    const hosts = all.filter((h) => h.connection === connection);
    const members = hosts.map((h) => h.member);
    const prepared = await prepareRun({
      allHosts: all, hosts, knownHostsPath, key, playbook: 'os-update.yml',
      hostVars: (h) => ({ anvilonix_member: h.member }),
    });
    let started;
    try {
      // The stop file's path depends on the run id, so it is added once the id exists.
      started = await runs.start({
        kind: 'os-update', target: connection, user,
        cmd: prepared.cmd, args: prepared.args, env: prepared.env, cwd: prepared.work,
        timeoutMs: hosts.length * 3600 * 1000 + 15 * 60 * 1000,
        fields: { members, stopRequested: false },
        argsFor: (id) => [...prepared.args.slice(0, -1), '-e', JSON.stringify({ anvilonix_stop_file: runs.stopFile(id) }), prepared.args.at(-1)],
        finalStatus: async (status, record) => {
          if (status !== 'success') return status;
          const { hosts: progress } = progressFromLog(await runs.log(record.id), members);
          return progress.every((h) => h.state === 'done') ? 'success' : 'stopped';
        },
      });
    } catch (err) {
      await prepared.cleanup();
      throw err;
    }
    followUp = started.done.then(async () => {
      await prepared.cleanup();
      try { await scanner.scan({ connection, user: 'after-update' }); } catch (err) { log.error(`scan after update failed: ${err.message}`); }
    });
    return started.run;
  }

  async function progress(run) {
    if (run?.kind !== 'os-update') return null;
    return progressFromLog(await runs.log(run.id), run.members || []);
  }

  return { plan, start, progress, settled: () => followUp };
}
