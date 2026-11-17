import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORWARD_PROTOCOLS, validateForwardForm, forwardRule, normalizeNetworkForward, addForwardRule, removeForwardRule } from '../lib/forwardForm.js';
import { createIncusClient } from '../lib/incusClient.js';
import { makeApp, loggedInAgent } from './_agent.js';

const valid = { listenAddress: '192.168.1.50', protocol: 'tcp', listenPort: 8080, targetAddress: '10.0.0.5', targetPort: 80 };
const incusForward = (ports, extra = {}) => ({ listen_address: '192.168.1.50', description: 'web', config: {}, ports, location: 'none', ...extra });
const port = (listen_port, protocol = 'tcp') => ({ protocol, listen_port: String(listen_port), target_address: '10.0.0.5', target_port: '80' });

test('protocols are tcp and udp', () => {
  assert.deepEqual(FORWARD_PROTOCOLS, ['tcp', 'udp']);
});

test('a rule needs IP listen and target addresses of one family and single valid ports', () => {
  assert.equal(validateForwardForm(valid).ok, true);
  for (const [field, value, message] of [['listenAddress', '', 'listen address'], ['listenAddress', 'host.lan', 'listen address'], ['listenPort', 0, 'listen port'],
    ['listenPort', '80-90', 'listen port'], ['protocol', 'icmp', 'protocol'], ['targetAddress', 'web', 'target address'], ['targetAddress', 'fd00::5', 'same IP family'],
    ['targetPort', 70000, 'target port'], ['description', 'a\nb', 'description'], ['target', '../x', 'cluster member']]) {
    const v = validateForwardForm({ ...valid, [field]: value });
    assert.equal(v.ok, false, field);
    assert.ok(v.errors.some((e) => e.includes(message)), `${field}: ${v.errors}`);
  }
  assert.throws(() => forwardRule({ ...valid, listenAddress: '' }), { statusCode: 400 });
  assert.deepEqual(forwardRule(valid), { listenAddress: '192.168.1.50', protocol: 'tcp', listenPort: '8080', targetAddress: '10.0.0.5', targetPort: '80', description: '' });
});

test('Incus forwards normalise to a listen address with port rules', () => {
  assert.deepEqual(normalizeNetworkForward(incusForward([port(8080)], { location: 'lab02', config: { target_address: '10.0.0.9' } })), {
    listenAddress: '192.168.1.50', description: 'web', defaultTarget: '10.0.0.9', location: 'lab02',
    ports: [{ protocol: 'tcp', listenPort: '8080', targetAddress: '10.0.0.5', targetPort: '80', description: '' }],
  });
  assert.equal(normalizeNetworkForward(incusForward([])).location, null);
});

test('adding creates a forward for a new address and appends to an existing one', () => {
  const rule = forwardRule(valid);
  assert.deepEqual(addForwardRule(null, rule), { method: 'POST', body: { listen_address: '192.168.1.50', description: '', config: {}, ports: [port(8080)] } });
  const appended = addForwardRule(incusForward([port(443)], { etag: 'x' }), rule);
  assert.equal(appended.method, 'PUT');
  assert.deepEqual(appended.body, { description: 'web', config: {}, ports: [port(443), port(8080)] });
  assert.throws(() => addForwardRule(incusForward([port(8080)]), rule), { statusCode: 409 });
  assert.equal(addForwardRule(incusForward([port(8080, 'udp')]), rule).method, 'PUT');
});

test('removing drops one rule and deletes the forward only when nothing remains', () => {
  assert.deepEqual(removeForwardRule(incusForward([port(443), port(8080)]), { protocol: 'tcp', listenPort: '8080' }), { method: 'PUT', body: { description: 'web', config: {}, ports: [port(443)] } });
  assert.deepEqual(removeForwardRule(incusForward([port(8080)]), { protocol: 'tcp', listenPort: '8080' }), { method: 'DELETE' });
  assert.equal(removeForwardRule(incusForward([port(8080)], { config: { target_address: '10.0.0.9' } }), { protocol: 'tcp', listenPort: '8080' }).method, 'PUT');
  assert.throws(() => removeForwardRule(incusForward([port(443)]), { protocol: 'tcp', listenPort: '8080' }), { statusCode: 409 });
});

test('the Incus client addresses forwards by listen address and optional member', async () => {
  const calls = [];
  const c = createIncusClient({ request: async ({ method, path }) => { calls.push(`${method} ${path}`); return { statusCode: 200, json: { type: 'sync', metadata: {} } }; } });
  await c.getNetworkForward('br0', '192.168.1.50');
  await c.updateNetworkForward('br0', 'fd00::1', {}, 'lab02');
  await c.deleteNetworkForward('br0', '192.168.1.50', 'lab02');
  assert.deepEqual(calls, ['GET /1.0/networks/br0/forwards/192.168.1.50', 'PUT /1.0/networks/br0/forwards/fd00%3A%3A1?target=lab02', 'DELETE /1.0/networks/br0/forwards/192.168.1.50?target=lab02']);
});

function forwardClient() {
  const state = { forwards: new Map(), calls: [] };
  const notFound = () => Object.assign(new Error('not found'), { statusCode: 404 });
  return { state, client: {
    listNetworkForwards: async () => [...state.forwards.values()],
    getNetworkForward: async (_net, addr) => { state.calls.push(`get ${addr}`); if (!state.forwards.has(addr)) throw notFound(); return structuredClone(state.forwards.get(addr)); },
    createNetworkForward: async (_net, body, target) => { state.calls.push(`create ${body.listen_address}${target ? '@' + target : ''}`); state.forwards.set(body.listen_address, { ...body, location: target || 'none' }); },
    updateNetworkForward: async (_net, addr, body) => { state.calls.push(`update ${addr}`); state.forwards.set(addr, { ...body, listen_address: addr }); },
    deleteNetworkForward: async (_net, addr) => { state.calls.push(`delete ${addr}`); state.forwards.delete(addr); },
  } };
}

test('forward routes add and remove single rules through the Incus forward model', async () => {
  const { state, client } = forwardClient();
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: async () => client });
  const admin = await loggedInAgent(app), operator = await loggedInAgent(app, 'pw', 'op');
  const created = await admin.post('/api/servers').send({ id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' });
  const base = `/api/servers/${created.body.id}/networks/br0/forwards`;
  assert.equal((await operator.post(base).send(valid)).status, 403);
  assert.equal((await admin.post(base).send({ ...valid, listenAddress: '' })).status, 400);
  assert.deepEqual((await admin.post(base).send(valid)).body, { ok: true, created: true });
  assert.deepEqual((await admin.post(base).send({ ...valid, listenPort: 8443, targetPort: 443 })).body, { ok: true, created: false });
  assert.equal((await admin.post(base).send(valid)).status, 409);
  const list = (await admin.get(base)).body;
  assert.deepEqual(list[0].ports.map((p) => p.listenPort), ['8080', '8443']);
  assert.deepEqual((await admin.delete(`${base}/192.168.1.50/tcp/8080`)).body, { ok: true, deletedForward: false });
  assert.deepEqual((await admin.delete(`${base}/192.168.1.50/tcp/8443`)).body, { ok: true, deletedForward: true });
  assert.equal(state.forwards.size, 0);
  assert.equal((await admin.delete(`${base}/not-an-ip/tcp/80`)).status, 400);
  assert.deepEqual(state.calls.filter((c) => !c.startsWith('get')), ['create 192.168.1.50', 'update 192.168.1.50', 'update 192.168.1.50', 'delete 192.168.1.50']);
});
