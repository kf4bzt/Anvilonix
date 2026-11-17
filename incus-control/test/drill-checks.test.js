import test from 'node:test';
import assert from 'node:assert/strict';
import { drillChecks, drillIsolated, parseFailedUnits, parseInit, parseListeningPorts } from '../lib/drillChecks.js';
import { gatherSignals } from '../lib/alertSignals.js';
import { makeApp, loggedInAgent } from './_agent.js';

const drillId = 'drill-0123456789abcdef';
const copy = (extra = {}) => ({ name: 'drill-web-a1b2c3', type: 'container', status: 'Running',
  config: { 'volatile.uuid': 'job-1', 'user.anvilonix.drill': drillId },
  expanded_devices: { root: { type: 'disk', path: '/', pool: 'default' }, eth0: { type: 'none' } }, ...extra });
const tcp = [
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
  '   0: 00000000:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1',
  '   1: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 2 1',
  '   2: 0100007F:C350 0100007F:0050 01 00000000:00000000 00:00000000 00000000     0        0 3 1',
].join('\n');
const tcp6 = ['  sl  local_address                         remote_address                        st', '   0: 00000000000000000000000000000000:01BB 00000000000000000000000000000000:0000 0A'].join('\n');
function client({ instance = copy(), after, outputs = {}, throwOn = [] } = {}) {
  const commands = [];
  let reads = 0;
  return { commands,
    getInstance: async () => (reads++ === 0 ? instance : (after ?? instance)),
    execNonInteractive: async (_name, command) => {
      commands.push(command.join(' '));
      const key = command.join(' ');
      if (throwOn.includes(key)) throw new Error('agent');
      const defaults = { 'uname -s': 'Linux\n', 'systemctl is-system-running': 'running\n', 'systemctl list-units --state=failed --no-legend --plain': '',
        'cat /proc/net/tcp': tcp, 'cat /proc/net/tcp6': tcp6, 'cat /proc/uptime': '93.71 120.10\n' };
      const out = key in outputs ? outputs[key] : defaults[key];
      return typeof out === 'object' ? out : { returnCode: 0, stdout: out };
    } };
}

test('a healthy drill copy reports init, failed units, listening TCP ports and uptime', async () => {
  const c = client();
  const result = await drillChecks(c, 'drill-web-a1b2c3', { uuid: 'job-1', drillId });
  assert.equal(result.agent, 'available');
  assert.equal(result.init, 'running');
  assert.deepEqual(result.failedUnits, []);
  assert.deepEqual(result.listeningPorts, [80, 443, 8080]);
  assert.equal(result.uptimeSeconds, 94);
  assert.deepEqual(c.commands, ['uname -s', 'systemctl is-system-running', 'systemctl list-units --state=failed --no-legend --plain', 'cat /proc/net/tcp', 'cat /proc/net/tcp6', 'cat /proc/uptime']);
});

test('a degraded system lists its failed units even though systemctl exits non-zero', async () => {
  const result = await drillChecks(client({ outputs: {
    'systemctl is-system-running': { returnCode: 1, stdout: 'degraded\n' },
    'systemctl list-units --state=failed --no-legend --plain': 'nginx.service loaded failed failed A web server\nbad;unit$ x\n',
  } }), 'drill-web-a1b2c3', { uuid: 'job-1', drillId });
  assert.equal(result.init, 'degraded');
  assert.deepEqual(result.failedUnits, ['nginx.service']);
});

test('a guest without a responding agent is reported, not treated as failed', async () => {
  const c = client({ throwOn: ['uname -s'] });
  const result = await drillChecks(c, 'drill-web-a1b2c3', { uuid: 'job-1', drillId });
  assert.equal(result.agent, 'unavailable');
  assert.equal(result.listeningPorts, null);
  assert.deepEqual(c.commands, ['uname -s']);
});

test('a guest without systemd reports an unsupported init but still lists ports', async () => {
  const result = await drillChecks(client({ outputs: { 'systemctl is-system-running': { returnCode: 127, stdout: '' } } }), 'drill-web-a1b2c3', { uuid: 'job-1', drillId });
  assert.equal(result.init, 'unsupported');
  assert.deepEqual(result.listeningPorts, [80, 443, 8080]);
});

test('only running, labelled, UUID-matched, isolated drill copies qualify', async () => {
  const body = { uuid: 'job-1', drillId };
  const refusals = [
    ['web', copy({ name: 'web' })],
    ['drill-web-a1b2c3', copy({ status: 'Stopped' })],
    ['drill-web-a1b2c3', copy({ config: { 'volatile.uuid': 'other', 'user.anvilonix.drill': drillId } })],
    ['drill-web-a1b2c3', copy({ config: { 'volatile.uuid': 'job-1' } })],
    ['drill-web-a1b2c3', copy({ expanded_devices: { root: { type: 'disk', path: '/', pool: 'default' }, eth0: { type: 'nic', network: 'incusbr0' } } })],
  ];
  for (const [name, instance] of refusals) {
    const c = client({ instance });
    await assert.rejects(drillChecks(c, name, body), { statusCode: 409 });
    assert.deepEqual(c.commands, []);
  }
  await assert.rejects(drillChecks(client(), 'drill-web-a1b2c3', { uuid: 'job-1', drillId: 'drill-nope' }), { statusCode: 400 });
  await assert.rejects(drillChecks(client(), 'drill-web-a1b2c3', { drillId }), { statusCode: 400 });
});

test('a copy that changes during checks is rejected', async () => {
  await assert.rejects(drillChecks(client({ after: copy({ status: 'Stopped' }) }), 'drill-web-a1b2c3', { uuid: 'job-1', drillId }), /changed/);
});

test('parsers reject garbage and bound their output', () => {
  assert.equal(parseInit('<script>\n'), 'unsupported');
  assert.equal(parseInit('starting\nextra'), 'starting');
  const many = Array.from({ length: 60 }, (_, i) => `unit${i}.service loaded failed failed x`).join('\n');
  assert.deepEqual(parseFailedUnits(many).failedUnits.length, 50);
  assert.equal(parseFailedUnits(many).failedUnitsTruncated, true);
  assert.deepEqual(parseListeningPorts('header\nnot a row\n 0: 00000000:ZZZZ 0 0A\n 1: 00000000:0000 0 0A'), []);
  assert.equal(drillIsolated({ expanded_devices: { a: { type: 'disk', path: '/' }, b: { type: 'disk', path: '/' } } }), false);
  assert.equal(drillIsolated({}), false);
});

test('alert signals ignore drill copies', async () => {
  const c = { listInstances: async () => [copy({ status: 'Stopped' }), { name: 'web', status: 'Stopped', config: {} }],
    listStoragePools: async () => [], getCluster: async () => ({ enabled: false }), getResources: async () => ({}), serverInfo: async () => ({}) };
  const signals = await gatherSignals(c, { id: 'lab', name: 'Lab' });
  assert.deepEqual(signals.instances.map((i) => i.name), ['web']);
});

test('the drill-checks route requires an administrator', async () => {
  const c = client();
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: async () => c });
  const admin = await loggedInAgent(app), operator = await loggedInAgent(app, 'pw', 'op');
  const created = await admin.post('/api/servers').send({ id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' });
  const path = `/api/servers/${created.body.id}/instances/drill-web-a1b2c3/drill-checks`;
  assert.equal((await operator.post(path).send({ uuid: 'job-1', drillId })).status, 403);
  const res = await admin.post(path).send({ uuid: 'job-1', drillId });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(res.body.listeningPorts, [80, 443, 8080]);
});
