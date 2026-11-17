import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LB_LABEL, validateLoadBalancer, renderHaproxyConfig, revisionOf, cloudInitFor, instanceSpec, applyCommands, parseStats, topologyBackends } from '../lib/loadBalancerSpec.js';
import { makeApp, loggedInAgent } from './_agent.js';

const frontend = (extra = {}) => ({ name: 'web', mode: 'http', listenPort: 80, balance: 'roundrobin', healthCheck: { type: 'http', path: '/healthz', intervalSeconds: 5 },
  backends: [{ address: '10.0.0.11', port: 8080 }, { address: '10.0.0.12', port: 8080, weight: 50 }], ...extra });
const input = (extra = {}) => ({ name: 'web-lb', network: 'incusbr0', frontends: [frontend()], ...extra });

test('specs validate names, ports, modes, checks and backends', () => {
  const spec = validateLoadBalancer(input({ ipv4: '10.0.0.20' }));
  assert.equal(spec.ipv4, '10.0.0.20');
  assert.deepEqual(spec.frontends[0].backends, [{ address: '10.0.0.11', port: 8080, weight: 100 }, { address: '10.0.0.12', port: 8080, weight: 50 }]);
  assert.deepEqual(validateLoadBalancer(input({ frontends: [frontend({ healthCheck: undefined, balance: undefined })] })).frontends[0].healthCheck, { type: 'tcp', path: null, intervalSeconds: 5 });
  const bad = [
    { name: '1lb' }, { network: '' }, { ipv4: 'fd00::1' }, { frontends: [] },
    { frontends: [frontend({ name: 'Web' })] }, { frontends: [frontend(), frontend({ listenPort: 81 })] }, { frontends: [frontend(), frontend({ name: 'api' })] },
    { frontends: [frontend({ mode: 'udp' })] }, { frontends: [frontend({ listenPort: 0 })] }, { frontends: [frontend({ balance: 'random' })] },
    { frontends: [frontend({ healthCheck: { type: 'http', path: 'no-slash' } })] }, { frontends: [frontend({ healthCheck: { type: 'tcp', intervalSeconds: 1 } })] },
    { frontends: [frontend({ backends: [] })] }, { frontends: [frontend({ backends: [{ address: 'web.lan', port: 80 }] })] },
    { frontends: [frontend({ backends: [{ address: '10.0.0.1', port: 80 }, { address: '10.0.0.1', port: 80 }] })] },
    { frontends: [frontend({ backends: [{ address: '10.0.0.1', port: 80, weight: 0 }] })] },
  ];
  for (const b of bad) assert.throws(() => validateLoadBalancer(input(b)), { statusCode: 400 }, JSON.stringify(b));
});

test('rendering is deterministic, carries its revision and maps every frontend and backend', () => {
  const spec = validateLoadBalancer(input({ frontends: [frontend(), frontend({ name: 'db', mode: 'tcp', listenPort: 5432, balance: 'leastconn', healthCheck: { type: 'none' }, backends: [{ address: 'fd00::5', port: 5432 }] })] }));
  const a = renderHaproxyConfig(spec), b = renderHaproxyConfig(structuredClone(spec));
  assert.equal(a.revision, b.revision);
  assert.equal(revisionOf(a.config), a.revision);
  for (const line of ['  stats socket /run/haproxy/admin.sock mode 660 level operator', 'frontend fe_web', '  bind :80', '  option forwardfor', '  option httpchk GET /healthz',
    '  server s1 10.0.0.11:8080 weight 100 check inter 5s', '  server s2 10.0.0.12:8080 weight 50 check inter 5s', 'backend be_db', '  balance leastconn', '  server s1 ipv6@fd00::5:5432 weight 100'])
    assert.ok(a.config.split('\n').includes(line), line);
  assert.notEqual(renderHaproxyConfig({ ...spec, frontends: [spec.frontends[0]] }).revision, a.revision);
});

test('the instance is a labelled cloud-init container whose payload is the rendered file', () => {
  const spec = validateLoadBalancer(input({ ipv4: '10.0.0.20' })), rendered = renderHaproxyConfig(spec), inst = instanceSpec(spec, rendered);
  assert.equal(inst.config[LB_LABEL], 'web-lb');
  assert.equal(inst.source.alias, 'debian/12/cloud');
  assert.deepEqual(inst.devices.eth0, { type: 'nic', network: 'incusbr0', name: 'eth0', 'ipv4.address': '10.0.0.20' });
  const ci = cloudInitFor(rendered), b64 = ci.match(/content: (\S+)/)[1];
  assert.equal(Buffer.from(b64, 'base64').toString(), rendered.config);
  assert.match(ci, /haproxy -c -f \/etc\/anvilonix\/haproxy.cfg && install/);
  const cmds = applyCommands(rendered);
  assert.equal(Buffer.from(cmds.write[4], 'base64').toString(), rendered.config);
  assert.deepEqual(cmds.write.slice(0, 4), ['sh', '-c', 'umask 022; printf %s "$1" | base64 -d > /etc/haproxy/haproxy.cfg.new', 'sh']);
});

test('show stat output becomes per-backend health in backend order', () => {
  const spec = validateLoadBalancer(input());
  const csv = '# pxname,svname,qcur,status,check_status\nfe_web,FRONTEND,,OPEN,\nbe_web,s2,0,DOWN,L4CON\nbe_web,s1,0,UP 2/3,L7OK\nbe_web,BACKEND,0,UP,\n';
  assert.deepEqual(parseStats(csv, spec), [{ frontend: 'web', backends: [{ address: '10.0.0.11', port: 8080, status: 'UP', check: 'L7OK' }, { address: '10.0.0.12', port: 8080, status: 'DOWN', check: 'L4CON' }] }]);
  assert.equal(parseStats('garbage', spec), null);
  assert.equal(parseStats('# pxname,svname,status\nbe_web,s1,no check\n', spec)[0].backends[0].status, 'no check');
});

test('topology sees backends for new and legacy records', () => {
  assert.deepEqual(topologyBackends(validateLoadBalancer(input())), [{ targets: ['10.0.0.11', '10.0.0.12'] }]);
  assert.deepEqual(topologyBackends({ backends: [{ targets: ['10.0.0.9'] }] }), [{ targets: ['10.0.0.9'] }]);
});

function incus({ cloudInit = 'status: done', validate = { returnCode: 0, stdout: 'Configuration file is valid' } } = {}) {
  const state = { instances: new Map(), exec: [], calls: [], files: new Map() };
  const notFound = () => Object.assign(new Error('not found'), { statusCode: 404 });
  const client = {
    getNetwork: async (name) => { if (name === 'missing') throw notFound(); return { name, managed: name !== 'external', type: name === 'phys' ? 'physical' : 'bridge' }; },
    getInstance: async (name) => { if (!state.instances.has(name)) throw notFound(); return structuredClone(state.instances.get(name)); },
    listInstances: async () => [...state.instances.values()],
    createInstance: async (spec) => { state.calls.push(`create ${spec.name}`); state.instances.set(spec.name, { name: spec.name, status: 'Stopped', config: { ...spec.config, 'volatile.uuid': 'uuid-' + spec.name }, state: { network: { eth0: { addresses: [{ family: 'inet', scope: 'global', address: '10.0.0.20' }] } } } }); },
    instanceAction: async (name, action) => { state.calls.push(`${action} ${name}`); state.instances.get(name).status = action === 'stop' ? 'Stopped' : 'Running'; },
    deleteInstance: async (name) => { state.calls.push(`delete ${name}`); state.instances.delete(name); },
    execNonInteractive: async (name, argv) => {
      const key = argv.slice(0, 3).join(' '); state.exec.push(key);
      if (argv[0] === 'cloud-init') return { returnCode: 0, stdout: cloudInit };
      if (argv[0] === 'head') return state.files.has(name) ? { returnCode: 0, stdout: state.files.get(name).split('\n')[0] } : { returnCode: 1, stdout: '' };
      if (key.includes('show stat')) return { returnCode: 0, stdout: '# pxname,svname,status,check_status\nbe_web,s1,UP,L7OK\nbe_web,s2,DOWN,L4CON\n' };
      if (key.includes('base64 -d')) { state.pending = Buffer.from(argv[4], 'base64').toString(); return { returnCode: 0, stdout: '' }; }
      if (key.includes('haproxy -c')) return validate;
      if (key.includes('mv /etc/haproxy')) { state.files.set(name, state.pending); return { returnCode: 0, stdout: '' }; }
      throw new Error('unexpected command ' + key);
    },
  };
  return { state, client };
}
async function setup(options) {
  const { state, client } = incus(options);
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: async () => client });
  const admin = await loggedInAgent(app), operator = await loggedInAgent(app, 'pw', 'op');
  const created = await admin.post('/api/servers').send({ id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' });
  return { state, app, admin, operator, serverId: created.body.id, base: `/api/servers/${created.body.id}/loadbalancers` };
}

test('create checks the network and name, then provisions a labelled container and records it', async () => {
  const x = await setup();
  assert.equal((await x.operator.post(x.base).send(input())).status, 403);
  assert.equal((await x.admin.post(x.base).send(input({ network: 'missing' }))).status, 400);
  assert.equal((await x.admin.post(x.base).send(input({ network: 'phys' }))).status, 400);
  const res = await x.admin.post(x.base).send(input());
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.instanceUuid, 'uuid-web-lb');
  assert.match(res.body.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(x.state.calls, ['create web-lb', 'start web-lb']);
  assert.equal(x.state.instances.get('web-lb').config[LB_LABEL], 'web-lb');
  assert.equal((await x.admin.post(x.base).send(input())).status, 409);
  const list = (await x.admin.get(x.base)).body;
  assert.equal(list[0].instanceStatus, 'Running');
  assert.equal(list[0].address, '10.0.0.20');
  assert.equal(list[0].template.name, 'HAProxy');
});

test('status reports provisioning, then ready with backend health once the revision is live', async () => {
  const x = await setup({ cloudInit: 'status: running' });
  const lb = (await x.admin.post(x.base).send(input())).body;
  assert.equal((await x.admin.get(`${x.base}/web-lb/status`)).body.state, 'provisioning');
  const ready = await setup();
  await ready.admin.post(ready.base).send(input());
  const rendered = renderHaproxyConfig(validateLoadBalancer(input()));
  ready.state.files.set('web-lb', rendered.config);
  const status = (await ready.admin.get(`${ready.base}/web-lb/status`)).body;
  assert.equal(status.state, 'ready');
  assert.deepEqual(status.health[0].backends.map((b) => b.status), ['UP', 'DOWN']);
  ready.state.files.set('web-lb', '# anvilonix-revision ' + 'f'.repeat(64));
  assert.equal((await ready.admin.get(`${ready.base}/web-lb/status`)).body.state, 'drift');
  assert.equal(lb.name, 'web-lb');
});

test('update validates inside the balancer before reloading and binds to the read revision', async () => {
  const x = await setup();
  const lb = (await x.admin.post(x.base).send(input())).body;
  const next = { frontends: [frontend({ backends: [{ address: '10.0.0.13', port: 8080 }] })] };
  assert.equal((await x.admin.put(`${x.base}/web-lb`).send({ ...next, expectedRevision: 'stale' })).status, 409);
  const res = await x.admin.put(`${x.base}/web-lb`).send({ ...next, expectedRevision: lb.revision });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.applied, true);
  assert.notEqual(res.body.revision, lb.revision);
  assert.equal(revisionOf(x.state.files.get('web-lb')), res.body.revision);
  assert.deepEqual(x.state.exec.filter((c) => c.startsWith('sh')).map((c) => c.split(' ').slice(2).join(' ').slice(0, 30)), ['umask 022; printf %s "$1" | ba', 'haproxy -c -f /etc/haproxy/hap', 'mv /etc/haproxy/haproxy.cfg.ne']);
  const unchanged = await x.admin.put(`${x.base}/web-lb`).send({ ...next, expectedRevision: res.body.revision });
  assert.equal(unchanged.body.applied, false);
});

test('a configuration HAProxy rejects is not activated and the record keeps its revision', async () => {
  const x = await setup({ validate: { returnCode: 1, stdout: '[ALERT] parsing error' } });
  const lb = (await x.admin.post(x.base).send(input())).body;
  const res = await x.admin.put(`${x.base}/web-lb`).send({ frontends: [frontend({ listenPort: 8081 })], expectedRevision: lb.revision });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /live configuration is unchanged.*parsing error/);
  assert.ok(!x.state.exec.some((c) => c.includes('mv /etc/haproxy')));
  assert.equal((await x.admin.get(`${x.base}/web-lb`)).body.revision, lb.revision);
});

test('update waits for provisioning and refuses legacy records', async () => {
  const x = await setup({ cloudInit: 'status: running' });
  const lb = (await x.admin.post(x.base).send(input())).body;
  assert.match((await x.admin.put(`${x.base}/web-lb`).send({ frontends: [frontend({ listenPort: 81 })], expectedRevision: lb.revision })).body.error, /still provisioning/);
  x.app.locals.loadBalancerStore.save({ name: 'old', serverId: x.serverId, templateId: 'traefik', backends: [] });
  assert.equal((await x.admin.put(`${x.base}/old`).send({ frontends: [frontend()], expectedRevision: undefined })).status, 409);
});

test('delete is bound to the live UUID and label, and clears records whose instance is gone', async () => {
  const x = await setup();
  await x.admin.post(x.base).send(input());
  assert.equal((await x.operator.delete(`${x.base}/web-lb`).send({ expectedUuid: 'uuid-web-lb' })).status, 403);
  assert.equal((await x.admin.delete(`${x.base}/web-lb`).send({ expectedUuid: 'other' })).status, 409);
  x.state.instances.get('web-lb').config[LB_LABEL] = 'someone-else';
  assert.equal((await x.admin.delete(`${x.base}/web-lb`).send({ expectedUuid: 'uuid-web-lb' })).status, 409);
  x.state.instances.get('web-lb').config[LB_LABEL] = 'web-lb';
  assert.deepEqual((await x.admin.delete(`${x.base}/web-lb`).send({ expectedUuid: 'uuid-web-lb' })).body, { ok: true, instanceDeleted: true });
  assert.ok(x.state.calls.includes('delete web-lb'));
  x.app.locals.loadBalancerStore.save({ name: 'gone', serverId: x.serverId, templateId: 'traefik', backends: [] });
  assert.deepEqual((await x.admin.delete(`${x.base}/gone`).send({})).body, { ok: true, instanceDeleted: false });
  assert.equal((await x.admin.get(x.base)).body.length, 0);
});

test('render returns the revision and file without touching Incus', async () => {
  const x = await setup();
  const res = await x.admin.post(`${x.base}/render`).send({ frontends: [frontend()] });
  assert.equal(res.status, 200);
  assert.equal(res.body.revision, renderHaproxyConfig(validateLoadBalancer(input())).revision);
  assert.equal((await x.admin.post(`${x.base}/render`).send({ frontends: [] })).status, 400);
  assert.equal((await x.operator.post(`${x.base}/render`).send({ frontends: [frontend()] })).status, 403);
  assert.deepEqual(x.state.calls, []);
});
