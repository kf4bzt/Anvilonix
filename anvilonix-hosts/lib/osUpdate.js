// Host update runs: the plan an administrator reviews, a revision that pins the review to
// what was shown, progress read from the run log, and a scan of the connection once the
// run ends. Two kinds:
//   os-update     playbooks/os-update.yml, one host at a time, Incus held (step 2)
//   incus-upgrade playbooks/incus-upgrade.yml, every member together to one exact Incus
//                 version, no evacuation (step 3)
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { STANDALONE, validConnection, validMember } from './inventory.js';
import { prepareRun } from './ansible.js';

const SCAN_MAX_AGE_MS = 24 * 3600 * 1000;
export const KINDS = ['os-update', 'incus-upgrade'];
const fail = (status, message) => Object.assign(new Error(message), { status });
const label = (member) => (member === STANDALONE ? 'This server' : member);
// "1:7.6-ubuntu26.04-202611072126" -> "7.6"
export const upstream = (v) => String(v || '').replace(/^\d+:/, '').replace(/-.*$/, '');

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

  // What a review shows, and why it cannot start yet. The revision changes when any host,
  // its last scan, the skipped list or (for an Incus upgrade) the target version changes.
  async function plan(connection, { skip = [], kind = 'os-update' } = {}) {
    if (!KINDS.includes(kind)) throw fail(400, 'Unknown kind of update');
    if (!validConnection(connection)) throw fail(400, 'Invalid connection');
    if (!Array.isArray(skip) || skip.length > 64 || !skip.every(validMember)) throw fail(400, 'Invalid members to skip');
    // Every member must change Incus version together, so an Incus upgrade skips no one.
    if (kind === 'incus-upgrade' && skip.length) throw fail(400, 'An Incus upgrade cannot skip members');
    const all = (await inventory.list()).filter((h) => h.connection === connection);
    if (!all.length) throw fail(404, 'No hosts are set up for this connection');
    const hosts = all.filter((h) => !skip.includes(h.member));
    const skipped = all.filter((h) => skip.includes(h.member)).map((h) => h.member);
    if (!hosts.length) throw fail(409, 'Every set-up host is skipped, so there is nothing to update');
    const results = (await scanner.results())[connection] || {};
    const problems = [];
    const members = hosts.map((h) => {
      const r = results[h.member];
      if (!r) problems.push(`${label(h.member)} has not been scanned yet. Scan it first.`);
      else if (!r.ok) problems.push(`${label(h.member)}: the last scan failed (${r.error}). Fix it and scan again.`);
      else if (clock() - Date.parse(r.checkedAt) > SCAN_MAX_AGE_MS) problems.push(`${label(h.member)} was last scanned more than a day ago. Scan again so the review is current.`);
      else if (r.memberMatches === false) problems.push(`${label(h.member)} reports itself as ${r.serverName || 'another server'}. Check its address.`);
      return {
        member: h.member, address: h.address, port: h.port, fingerprint: h.hostKey.fingerprint,
        checkedAt: r?.checkedAt || null, pending: r?.packages?.pending ?? null, security: r?.packages?.security ?? null, rebootRequired: r?.rebootRequired ?? null,
        incus: { installed: r?.incus?.installed ?? null, candidate: r?.incus?.candidate ?? null, held: r?.incus?.held ?? [] },
      };
    });
    let target = null;
    if (kind === 'os-update') {
      if (!problems.length && members.every((m) => m.pending === 0 && !m.rebootRequired)) problems.push('Every host is up to date and none needs a reboot.');
    } else if (!problems.length) {
      for (const m of members) {
        if (m.incus.held.length) problems.push(`${label(m.member)} holds ${m.incus.held.join(', ')}. Release them first: apt-mark unhold ${m.incus.held.join(' ')}`);
        if (!m.incus.installed) problems.push(`${label(m.member)} has no Incus package installed.`);
        else if (!m.incus.candidate) problems.push(`${label(m.member)} offers no Incus version to install. Check its Zabbly repository.`);
      }
      const candidates = [...new Set(members.map((m) => m.incus.candidate).filter(Boolean))];
      if (candidates.length > 1) problems.push(`The hosts offer different Incus versions (${candidates.map(upstream).join(', ')}). Every member must be upgraded to the same version: refresh their package lists and scan again.`);
      else if (candidates.length === 1) {
        target = candidates[0];
        if (members.every((m) => m.incus.installed === target)) problems.push(`Incus ${upstream(target)} is already installed on every host.`);
      }
    }
    const revision = createHash('sha256').update(JSON.stringify({ kind, connection, members, skipped, target })).digest('hex').slice(0, 32);
    return { kind, connection, standalone: hosts.some((h) => h.member === STANDALONE), members, skipped, target, problems, ready: !problems.length, revision };
  }

  async function start({ kind = 'os-update', connection, revision, skip = [], user }) {
    const current = await plan(connection, { skip, kind });
    if (current.revision !== revision) throw fail(409, 'The hosts or their pending updates changed since the review. Review again.');
    if (!current.ready) throw fail(409, current.problems[0]);
    const all = await inventory.list();
    const hosts = all.filter((h) => h.connection === connection && !skip.includes(h.member));
    const members = hosts.map((h) => h.member);
    const incus = kind === 'incus-upgrade';
    const prepared = await prepareRun({
      allHosts: all, hosts, knownHostsPath, key,
      playbook: incus ? 'incus-upgrade.yml' : 'os-update.yml',
      hostVars: (h) => ({ anvilonix_member: h.member }),
      extraVars: incus ? { anvilonix_incus_version: current.target } : {},
    });
    let started;
    try {
      started = await runs.start({
        kind, target: connection, user,
        cmd: prepared.cmd, args: prepared.args, env: prepared.env, cwd: prepared.work,
        timeoutMs: incus ? 30 * 60 * 1000 : hosts.length * 3600 * 1000 + 15 * 60 * 1000,
        fields: { members, skipped: current.skipped, stopRequested: false, ...(incus ? { version: current.target } : {}) },
        // An OS update can stop between hosts; the stop file's path needs the run id.
        argsFor: incus ? null : (id) => [...prepared.args.slice(0, -1), '-e', JSON.stringify({ anvilonix_stop_file: runs.stopFile(id) }), prepared.args.at(-1)],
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
    if (!KINDS.includes(run?.kind)) return null;
    return progressFromLog(await runs.log(run.id), run.members || []);
  }

  return { plan, start, progress, settled: () => followUp };
}
