import test from 'node:test';
import assert from 'node:assert/strict';
import { publishImage, publishPreview, templateSettings, PREPARE_SCRIPT } from '../lib/publishImage.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { makeApp, loggedInAgent } from './_agent.js';

const UUID = '11111111-2222-3333-4444-555555555555';
function source(extra = {}) {
  return {
    name: 'web', type: 'container', status: 'Running', location: 'lab02', profiles: ['default'],
    config: { 'volatile.uuid': UUID, 'image.os': 'Debian', 'image.release': 'bookworm', 'limits.cpu': '2', 'limits.memory': '2GiB', ...(extra.config || {}) },
    expanded_devices: { root: { type: 'disk', path: '/', pool: 'default', size: '10GiB' }, eth0: { type: 'nic', network: 'incusbr0' }, eth1: { type: 'nic', nictype: 'macvlan', parent: 'eno1' }, proxy: { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' }, data: { type: 'disk', pool: 'default', source: 'appdata', path: '/srv' }, gpu: { type: 'gpu' }, agent: { type: 'disk', source: 'agent:config' } },
    ...extra.inst,
  };
}
function fakeClient({ inst = source(), aliasTaken = false, prepareOut = 'Cleared the machine ID; each copy creates its own on first boot.\nANVILONIX-PREPARED\n', prepareCode = 0, failPublish = false, failDeleteTemp = false, execReadyAfter = 0 } = {}) {
  const calls = [];
  let execTries = 0;
  return {
    calls,
    getInstance: async (n) => { calls.push(['getInstance', n]); return inst; },
    getImageAlias: async (a) => { calls.push(['getImageAlias', a]); if (aliasTaken) return { name: a }; throw Object.assign(new Error('not found'), { statusCode: 404 }); },
    createSnapshot: async (n, s) => { calls.push(['createSnapshot', n, s]); },
    deleteSnapshot: async (n, s) => { calls.push(['deleteSnapshot', n, s]); },
    createInstance: async (spec, target) => { calls.push(['createInstance', spec, target]); },
    instanceAction: async (n, a, o) => { calls.push(['instanceAction', n, a, o]); },
    execNonInteractive: async (n, cmd) => {
      calls.push(['exec', n, cmd[2] === PREPARE_SCRIPT ? 'PREPARE' : cmd[2]]);
      if (cmd[2] === 'echo ready') { if (execTries++ < execReadyAfter) throw new Error('agent not running'); return { returnCode: 0, stdout: 'ready\n' }; }
      return { returnCode: prepareCode, stdout: prepareOut };
    },
    publishImage: async (body) => { calls.push(['publishImage', body]); if (failPublish) throw Object.assign(new Error('disk full'), { statusCode: 502, expose: true }); return { metadata: { fingerprint: 'f'.repeat(64) } }; },
    deleteInstance: async (n) => { calls.push(['deleteInstance', n]); if (failDeleteTemp) throw new Error('busy'); },
  };
}
const opts = { now: () => Date.parse('2026-11-19T10:20:30Z'), sleep: async () => {}, id: () => 'abc123' };

test('preparation copies the snapshot without networking, prepares it, publishes it and cleans up', async () => {
  const c = fakeClient();
  const r = await publishImage(c, 'web', { alias: 'web-base', description: 'Web server', uuid: UUID, user: 'alice' }, opts);
  const names = c.calls.map((x) => x[0]);
  assert.deepEqual(c.calls.find((x) => x[0] === 'createSnapshot'), ['createSnapshot', 'web', 'anvilonix-publish-20261119-102030']);
  const [, spec, target] = c.calls.find((x) => x[0] === 'createInstance');
  assert.equal(target, 'lab02');
  assert.deepEqual(spec.source, { type: 'copy', source: 'web/anvilonix-publish-20261119-102030', instance_only: true });
  assert.deepEqual(spec.devices, { eth0: { type: 'none' }, eth1: { type: 'none' }, proxy: { type: 'none' }, data: { type: 'none' }, gpu: { type: 'none' } }, 'only the root disk and agent drive stay');
  assert.equal(spec.name, 'anvilonix-publish-abc123');
  assert.ok(names.indexOf('exec') > names.indexOf('instanceAction'));
  const pub = c.calls.find((x) => x[0] === 'publishImage')[1];
  assert.deepEqual(pub.source, { type: 'instance', name: 'anvilonix-publish-abc123' });
  assert.deepEqual(pub.aliases, [{ name: 'web-base', description: 'Web server' }]);
  assert.equal(pub.properties['anvilonix.source'], 'web');
  assert.equal(pub.properties['anvilonix.source-uuid'], UUID);
  assert.equal(pub.properties['anvilonix.prepared'], 'true');
  assert.equal(pub.properties.os, 'Debian');
  assert.ok(names.includes('deleteInstance') && names.includes('deleteSnapshot'));
  assert.ok(!c.calls.some((x) => x[0] === 'instanceAction' && x[1] === 'web'), 'the source is never started or stopped');
  assert.equal(r.fingerprint, 'f'.repeat(64));
  assert.deepEqual(r.leftovers, []);
  assert.ok(r.report.includes('Cleared the machine ID; each copy creates its own on first boot.'));
  assert.ok(!r.report.includes('ANVILONIX-PREPARED'));
  assert.deepEqual(r.settings, { type: 'container', profiles: ['default'], cpu: 2, memory: '2GiB', network: 'incusbr0', ports: [{ host: 8080, container: 80 }] });
});

test('without preparation the snapshot is published directly', async () => {
  const c = fakeClient();
  const r = await publishImage(c, 'web', { alias: 'web-base', prepare: false, uuid: UUID }, opts);
  assert.ok(!c.calls.some((x) => x[0] === 'createInstance' || x[0] === 'exec'));
  assert.deepEqual(c.calls.find((x) => x[0] === 'publishImage')[1].source, { type: 'snapshot', name: 'web/anvilonix-publish-20261119-102030' });
  assert.equal(r.prepared, false);
  assert.ok(c.calls.some((x) => x[0] === 'deleteSnapshot'));
});

test('a changed instance, a taken name or a Windows guest is refused before anything is created', async () => {
  for (const [client, args, re, status] of [
    [fakeClient(), { uuid: 'other' }, /changed since the review/, 409],
    [fakeClient({ aliasTaken: true }), { uuid: UUID }, /already exists/, 409],
    [fakeClient({ inst: source({ config: { 'image.os': 'Windows' } }) }), { uuid: UUID }, /Linux guests only/, 400],
    [fakeClient(), { uuid: UUID, alias: 'Bad Name' }, /Invalid image name/, 400],
  ]) {
    await assert.rejects(publishImage(client, 'web', { alias: 'web-base', ...args }, opts), (e) => re.test(e.message) && e.statusCode === status);
    assert.ok(!client.calls.some((x) => x[0] === 'createSnapshot'));
  }
});

test('failures still remove the snapshot and temporary copy, and report what could not be removed', async () => {
  const bad = fakeClient({ prepareCode: 1, prepareOut: 'oops' });
  await assert.rejects(publishImage(bad, 'web', { alias: 'web-base', uuid: UUID }, opts), /Preparing the copy failed/);
  assert.ok(!bad.calls.some((x) => x[0] === 'publishImage'));
  assert.ok(bad.calls.some((x) => x[0] === 'deleteInstance') && bad.calls.some((x) => x[0] === 'deleteSnapshot'));

  const stuck = fakeClient({ failPublish: true, failDeleteTemp: true });
  await assert.rejects(publishImage(stuck, 'web', { alias: 'web-base', uuid: UUID }, opts), /disk full Remove by hand: temporary instance anvilonix-publish-abc123\./);
  assert.ok(stuck.calls.some((x) => x[0] === 'deleteSnapshot'));
});

test('a VM agent that never answers stops the publish', async () => {
  let t = 0;
  const c = fakeClient({ execReadyAfter: 1000 });
  await assert.rejects(publishImage(c, 'web', { alias: 'web-base', uuid: UUID }, { ...opts, now: () => (t += 60000) }), /did not become ready/);
  assert.ok(c.calls.some((x) => x[0] === 'deleteInstance'));
});

test('preview reports the instance, the name and the template settings', async () => {
  const p = await publishPreview(fakeClient({ aliasTaken: true }), 'web', 'web-base');
  assert.equal(p.instance.uuid, UUID); assert.equal(p.aliasTaken, true); assert.equal(p.rootSize, '10GiB'); assert.equal(p.windows, false);
  await assert.rejects(publishPreview(fakeClient(), 'web', '../x'), /Image name/);
  assert.deepEqual(templateSettings({ type: 'virtual-machine', profiles: [], config: { 'limits.cpu': '0-3', 'limits.memory': '50%' }, expanded_devices: {} }), { type: 'virtual-machine', profiles: ['default'] });
});

test('the prepare script clears identity and only reports success at the end', () => {
  assert.match(PREPARE_SCRIPT, /: > \/etc\/machine-id/);
  assert.match(PREPARE_SCRIPT, /rm -f \/etc\/ssh\/ssh_host_\*/);
  assert.match(PREPARE_SCRIPT, /ExecStart=\/usr\/bin\/ssh-keygen -A/);
  assert.match(PREPARE_SCRIPT, /cloud-init clean --logs/);
  assert.match(PREPARE_SCRIPT.trim(), /echo ANVILONIX-PREPARED$/);
});

test('create builds a local image source without a remote server', () => {
  assert.deepEqual(buildCreateSpec({ name: 'web2', image: 'web-base', imageSource: 'local' }).source, { type: 'image', alias: 'web-base' });
  assert.throws(() => buildCreateSpec({ name: 'web2', image: 'images:x', imageSource: 'local' }), /Invalid local image name/);
});

test('routes: administrators preview, publish and list published images', async () => {
  const c = fakeClient();
  c.listImages = async () => [
    { fingerprint: 'f'.repeat(64), type: 'container', size: 123, uploaded_at: '2026-11-19T10:21:00Z', aliases: [{ name: 'web-base' }], properties: { description: 'Web server', 'anvilonix.source': 'web', 'anvilonix.source-uuid': UUID, 'anvilonix.prepared': 'true', 'anvilonix.published-by': 'admin' } },
    { fingerprint: 'e'.repeat(64), aliases: [], properties: { os: 'Debian' }, cached: true },
  ];
  const { app, serversPath } = await makeApp({ clientFactory: () => c, users: [{ username: 'op', role: 'operator' }] });
  const agent = await loggedInAgent(app);
  const server = (await agent.post('/api/servers').send({ name: 'Lab', apiUrl: 'https://10.0.0.1:8443', fingerprint: 'a'.repeat(64) })).body;
  const base = `/api/servers/${server.id}/instances/web/publish-image`;
  const p = await agent.post(base + '/preview').send({ alias: 'web-base' });
  assert.equal(p.status, 200); assert.equal(p.body.instance.uuid, UUID);
  const r = await agent.post(base).send({ alias: 'web-base', uuid: UUID, description: 'Web server' });
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.alias, 'web-base');
  assert.equal(c.calls.find((x) => x[0] === 'publishImage')[1].properties['anvilonix.published-by'], 'admin');
  const list = await agent.get(`/api/servers/${server.id}/images/published`);
  assert.deepEqual(list.body.map((i) => [i.alias, i.source, i.prepared, i.publishedBy]), [['web-base', 'web', true, 'admin']]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(base + '/preview').send({ alias: 'x' })).status, 403);
  assert.equal((await op.post(base).send({ alias: 'x', uuid: UUID })).status, 403);
  void serversPath;
});
