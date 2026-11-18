import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInventory } from '../lib/inventory.js';
import { createRuns } from '../lib/runs.js';
import { createScanner } from '../lib/scan.js';
import { createOsUpdater, progressFromLog } from '../lib/osUpdate.js';
import { createApp } from '../app.js';
import { fakeSpawn, rawScan } from './helpers.js';
import { writeFile } from 'node:fs/promises';

const NOW = Date.parse('2026-11-18T12:00:00Z');
const hostKey = { type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:x' };
const TOKEN = 't'.repeat(40);
const marker = (event, member) => `ok: [h0] => {\n    "msg": "ANVILONIX host-${event} ${member}"\n}\n`;

// One fake ansible-playbook for both playbooks. os-update.yml follows `script(child, members, stopFile)`.
function fakeAnsible(script) {
  return fakeSpawn(async (child, _cmd, args) => {
    const inventory = await readFile(args[args.indexOf('-i') + 1], 'utf8');
    const lines = inventory.split('\n').filter((l) => /^h\d+ /.test(l));
    if (args.at(-1).endsWith('scan.yml')) {
      const outDir = JSON.parse(args[args.indexOf('-e') + 1]).anvilonix_output_dir;
      for (const line of lines) {
        const member = line.match(/anvilonix_member=(\S+)/)?.[1] || 'incus1';
        await writeFile(join(outDir, `${line.split(' ')[0]}.json`), JSON.stringify(rawScan({ serverName: member, pending: 0, security: 0 })));
      }
      return child.exit(0);
    }
    const extras = args.flatMap((a, i) => (args[i - 1] === '-e' ? [JSON.parse(a)] : []));
    const stopFile = extras.find((e) => e.anvilonix_stop_file)?.anvilonix_stop_file;
    await script(child, lines.map((l) => l.match(/anvilonix_member=(\S+)/)[1]), stopFile);
  });
}

async function setup(t, script = async (child, members) => { for (const m of members) child.stdout.write(marker('start', m) + marker('done', m)); child.exit(0); }) {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-update-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clock = { now: NOW };
  const inventory = createInventory(join(dir, 'inventory.json'));
  const ansible = fakeAnsible(script);
  const runs = createRuns({ dir: join(dir, 'runs'), spawnFn: ansible.fn, clock: () => clock.now });
  const key = { privateKeyPath: join(dir, 'k'), publicKey: 'ssh-ed25519 P anvilonix-hosts', fingerprint: 'SHA256:r' };
  const scanner = createScanner({ inventory, runs, key, dataDir: dir, clock: () => clock.now });
  const updater = createOsUpdater({ inventory, runs, scanner, key, dataDir: dir, clock: () => clock.now, log: { error() {} } });
  const app = createApp({ token: TOKEN, key, inventory, scanner, runs, updater, keyscanFn: async () => [] });
  for (const member of ['incus1', 'incus2']) await inventory.put({ connection: 'srv', member, address: `10.0.0.${member.at(-1)}`, port: 22, hostKey });
  return { dir, clock, inventory, runs, scanner, updater, ansible, app };
}
const results = (scanner) => scanner.results();
async function seedScan(scanner, dir, entries) {
  await writeFile(join(dir, 'scan.json'), JSON.stringify({ srv: entries }));
  return results(scanner);
}
const okResult = (member, extra = {}) => ({ checkedAt: new Date(NOW - 3600e3).toISOString(), ok: true, error: null, packages: { pending: 5, security: 1 }, rebootRequired: true, incus: {}, serverName: member, memberMatches: true, ...extra });

test('progressFromLog follows the playbook markers', () => {
  const log = marker('start', 'incus1') + marker('reboot', 'incus1') + marker('done', 'incus1') + marker('start', 'incus2') + marker('failed', 'incus2');
  assert.deepEqual(progressFromLog(log, ['incus1', 'incus2', 'incus3']), { hosts: [{ member: 'incus1', state: 'done' }, { member: 'incus2', state: 'failed' }, { member: 'incus3', state: 'pending' }], current: null });
  assert.equal(progressFromLog(marker('start', 'incus1') + marker('reboot', 'incus1'), ['incus1']).current, 'incus1');
  assert.equal(progressFromLog(marker('start', 'intruder'), ['incus1']).hosts[0].state, 'pending');
});

test('the plan lists every set-up host and blocks on missing, failed, stale or mismatched scans', async (t) => {
  const { dir, scanner, updater } = await setup(t);
  await assert.rejects(() => updater.plan('nothing'), (e) => e.status === 404);
  let p = await updater.plan('srv');
  assert.deepEqual(p.members.map((m) => m.member), ['incus1', 'incus2']);
  assert.deepEqual(p.problems, ['incus1 has not been scanned yet. Scan it first.', 'incus2 has not been scanned yet. Scan it first.']);
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: { checkedAt: new Date(NOW).toISOString(), ok: false, error: 'host unreachable' } });
  assert.match((await updater.plan('srv')).problems[0], /incus2: the last scan failed \(host unreachable\)/);
  await seedScan(scanner, dir, { incus1: okResult('incus1', { checkedAt: new Date(NOW - 25 * 3600e3).toISOString() }), incus2: okResult('incus2', { memberMatches: false, serverName: 'incus9' }) });
  assert.deepEqual((await updater.plan('srv')).problems, ['incus1 was last scanned more than a day ago. Scan again so the review is current.', 'incus2 reports itself as incus9. Check its address.']);
  await seedScan(scanner, dir, { incus1: okResult('incus1', { packages: { pending: 0 }, rebootRequired: false }), incus2: okResult('incus2', { packages: { pending: 0 }, rebootRequired: false }) });
  assert.deepEqual((await updater.plan('srv')).problems, ['Every host is up to date and none needs a reboot.']);
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: okResult('incus2') });
  p = await updater.plan('srv');
  assert.equal(p.ready, true);
  assert.equal(p.members[0].pending, 5);
});

test('a start must match the reviewed revision, then runs every member in order and rescans', async (t) => {
  const { dir, scanner, updater, runs, ansible, app } = await setup(t);
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: okResult('incus2') });
  const { revision } = await updater.plan('srv');
  const auth = { authorization: `Bearer ${TOKEN}` };
  await request(app).post('/api/runs/os-update').set(auth).send({ connection: 'srv', revision: 'stale' }).expect(409).expect((r) => assert.match(r.body.error, /changed since the review/));
  const started = await request(app).post('/api/runs/os-update').set(auth).send({ connection: 'srv', revision, user: 'alice' }).expect(202);
  assert.deepEqual(started.body.members, ['incus1', 'incus2']);
  // The playbook gets each host's member name and this run's stop file.
  const { args } = ansible.calls[0];
  assert.ok(args.at(-1).endsWith('playbooks/os-update.yml'));
  assert.ok(args.some((a) => a.includes(`"anvilonix_stop_file":"${runs.stopFile(started.body.id)}"`)));
  // Wait for the run and the scan that follows it.
  await updater.settled();
  const detail = await request(app).get(`/api/runs/${started.body.id}`).set(auth).expect(200);
  assert.equal(detail.body.run.status, 'success');
  assert.deepEqual(detail.body.progress.hosts, [{ member: 'incus1', state: 'done' }, { member: 'incus2', state: 'done' }]);
  assert.ok(ansible.calls[1].args.at(-1).endsWith('scan.yml'));
  assert.equal((await runs.list())[0].user, 'after-update');
  const out = await request(app).get(`/api/runs/${started.body.id}/output?offset=0`).set(auth).expect(200);
  assert.match(out.body.text, /host-done incus2/);
  const more = await request(app).get(`/api/runs/${started.body.id}/output?offset=${out.body.offset}`).set(auth).expect(200);
  assert.equal(more.body.text, '');
});

test('stop after this host: the playbook sees the stop file and the run ends as stopped', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { dir, scanner, updater, runs, app } = await setup(t, async (child, members, stopFile) => {
    child.stdout.write(marker('start', members[0]));
    await gate;
    child.stdout.write(marker('done', members[0]));
    const stop = await access(stopFile).then(() => true, () => false);
    if (!stop) for (const m of members.slice(1)) child.stdout.write(marker('start', m) + marker('done', m));
    child.exit(0);
  });
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: okResult('incus2') });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const run = await updater.start({ connection: 'srv', revision: (await updater.plan('srv')).revision, user: 'alice' });
  for (let i = 0; i < 100 && !(await runs.output(run.id)).text; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await request(app).get('/api/hosts').set(auth)).body.activeRun.id, run.id);
  const live = await request(app).get(`/api/runs/${run.id}`).set(auth).expect(200);
  assert.equal(live.body.progress.current, 'incus1');
  await request(app).post('/api/runs/not-a-run/stop').set(auth).expect(409);
  const stopped = await request(app).post(`/api/runs/${run.id}/stop`).set(auth).expect(200);
  assert.equal(stopped.body.stopRequested, true);
  // Another run cannot start while this one is active.
  await assert.rejects(() => scanner.scan({ connection: 'srv' }), (e) => e.status === 409);
  release();
  await updater.settled();
  const final = await runs.get(run.id);
  assert.equal(final.status, 'stopped');
  await assert.rejects(() => access(runs.stopFile(run.id)), /ENOENT/);
  const detail = await request(app).get(`/api/runs/${run.id}`).set(auth).expect(200);
  assert.deepEqual(detail.body.progress.hosts.map((h) => h.state), ['done', 'pending']);
});

test('a failed host leaves the run failed', async (t) => {
  const { dir, scanner, updater, runs } = await setup(t, async (child, members) => { child.stdout.write(marker('start', members[0]) + marker('failed', members[0])); child.exit(2); });
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: okResult('incus2') });
  const run = await updater.start({ connection: 'srv', revision: (await updater.plan('srv')).revision, user: 'alice' });
  await updater.settled();
  assert.equal((await runs.get(run.id)).status, 'failed');
});

test('a skipped member is left out of the plan, the revision and the run', async (t) => {
  const { dir, scanner, updater, runs, ansible, app } = await setup(t);
  // incus2's scan is stale, but it is skipped, so it does not block the plan.
  await seedScan(scanner, dir, { incus1: okResult('incus1'), incus2: okResult('incus2', { checkedAt: new Date(NOW - 48 * 3600e3).toISOString() }) });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const full = (await request(app).get('/api/plans/os-update?connection=srv').set(auth).expect(200)).body;
  assert.equal(full.ready, false);
  const skipped = (await request(app).get('/api/plans/os-update?connection=srv&skip=incus2').set(auth).expect(200)).body;
  assert.equal(skipped.ready, true);
  assert.deepEqual(skipped.members.map((m) => m.member), ['incus1']);
  assert.deepEqual(skipped.skipped, ['incus2']);
  assert.notEqual(skipped.revision, full.revision);
  // The skip must match the review: starting without it is refused.
  await request(app).post('/api/runs/os-update').set(auth).send({ connection: 'srv', revision: skipped.revision }).expect(409);
  const run = (await request(app).post('/api/runs/os-update').set(auth).send({ connection: 'srv', revision: skipped.revision, skip: ['incus2'], user: 'alice' }).expect(202)).body;
  assert.deepEqual(run.members, ['incus1']);
  assert.deepEqual(run.skipped, ['incus2']);
  const inventory = await readFile(ansible.calls[0].args[ansible.calls[0].args.indexOf('-i') + 1], 'utf8').catch(() => null);
  assert.ok(inventory === null || !inventory.includes('incus2'));
  await updater.settled();
  assert.equal((await runs.get(run.id)).status, 'success');
  await request(app).get('/api/plans/os-update?connection=srv&skip=incus1,incus2').set(auth).expect(409);
  await request(app).get('/api/plans/os-update?connection=srv&skip=bad%20name').set(auth).expect(400);
});

const incusResult = (member, incus = {}) => okResult(member, { incus: { installed: '1:7.5.1-ubuntu26.04-202610142155', candidate: '1:7.6-ubuntu26.04-202611072126', held: [], ...incus } });

test('an Incus upgrade plan targets the one version every host offers, and blocks on holds, mixed or missing versions', async (t) => {
  const { dir, scanner, updater } = await setup(t);
  await seedScan(scanner, dir, { incus1: incusResult('incus1'), incus2: incusResult('incus2') });
  const p = await updater.plan('srv', { kind: 'incus-upgrade' });
  assert.equal(p.ready, true);
  assert.equal(p.target, '1:7.6-ubuntu26.04-202611072126');
  assert.notEqual(p.revision, (await updater.plan('srv')).revision);
  await assert.rejects(() => updater.plan('srv', { kind: 'incus-upgrade', skip: ['incus2'] }), (e) => e.status === 400);
  await seedScan(scanner, dir, { incus1: incusResult('incus1', { held: ['incus', 'incus-base'] }), incus2: incusResult('incus2', { candidate: '1:7.7-ubuntu26.04-1' }) });
  const blocked = (await updater.plan('srv', { kind: 'incus-upgrade' })).problems;
  assert.ok(blocked.includes('incus1 holds incus, incus-base. Release them first: apt-mark unhold incus incus-base'), blocked.join('|'));
  assert.ok(blocked.some((x) => /offer different Incus versions \(7\.6, 7\.7\)/.test(x)), blocked.join('|'));
  await seedScan(scanner, dir, { incus1: incusResult('incus1', { installed: '1:7.6-ubuntu26.04-202611072126' }), incus2: incusResult('incus2', { installed: '1:7.6-ubuntu26.04-202611072126' }) });
  assert.deepEqual((await updater.plan('srv', { kind: 'incus-upgrade' })).problems, ['Incus 7.6 is already installed on every host.']);
  await seedScan(scanner, dir, { incus1: incusResult('incus1', { candidate: null }), incus2: incusResult('incus2') });
  assert.ok((await updater.plan('srv', { kind: 'incus-upgrade' })).problems[0].includes('incus1 offers no Incus version to install'));
});

test('an Incus upgrade run gets the exact target version, has no stop file and cannot be stopped between hosts', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { dir, scanner, updater, runs, ansible, app } = await setup(t, async (child, members) => {
    for (const m of members) child.stdout.write(marker('start', m));
    await gate;
    for (const m of members) child.stdout.write(marker('done', m));
    child.exit(0);
  });
  await seedScan(scanner, dir, { incus1: incusResult('incus1'), incus2: incusResult('incus2') });
  const auth = { authorization: `Bearer ${TOKEN}` };
  const { revision } = (await request(app).get('/api/plans/incus-upgrade?connection=srv').set(auth).expect(200)).body;
  await request(app).post('/api/runs/incus-upgrade').set(auth).send({ connection: 'srv', revision: (await updater.plan('srv')).revision }).expect(409);
  const run = (await request(app).post('/api/runs/incus-upgrade').set(auth).send({ connection: 'srv', revision, user: 'alice' }).expect(202)).body;
  assert.equal(run.kind, 'incus-upgrade');
  assert.equal(run.version, '1:7.6-ubuntu26.04-202611072126');
  const { args } = ansible.calls[0];
  assert.ok(args.at(-1).endsWith('playbooks/incus-upgrade.yml'));
  assert.equal(JSON.parse(args[args.indexOf('-e') + 1]).anvilonix_incus_version, '1:7.6-ubuntu26.04-202611072126');
  assert.equal(args.some((a) => a.includes('anvilonix_stop_file')), false);
  for (let i = 0; i < 100 && !(await runs.output(run.id)).text; i++) await new Promise((r) => setTimeout(r, 5));
  await request(app).post(`/api/runs/${run.id}/stop`).set(auth).expect(409).expect((r) => assert.match(r.body.error, /every member at once/));
  release();
  await updater.settled();
  const detail = (await request(app).get(`/api/runs/${run.id}`).set(auth).expect(200)).body;
  assert.equal(detail.run.status, 'success');
  assert.deepEqual(detail.progress.hosts.map((h) => h.state), ['done', 'done']);
});
