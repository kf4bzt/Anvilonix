import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function setup(client) {
  const { app } = await makeApp({ clientFactory: async () => client });
  const agent = await loggedInAgent(app);
  const { body } = await agent.post('/api/servers').send({ name: 'test', apiUrl: 'https://h:8443', fingerprint: 'F' });
  return { agent, base: `/api/servers/${body.id}` };
}

test('topology forwards skip unmanaged interfaces and retain real forward addresses and ports', async () => {
  const calls = [];
  const { agent, base } = await setup({
    listNetworks: async () => [{ name: 'eth0', managed: false }, { name: 'br0', managed: true }],
    listNetworkForwards: async name => {
      calls.push(name);
      return [{ listen_address: '192.0.2.1', ports: [
        { protocol: 'tcp', listen_port: '80', target_address: '192.0.2.2', target_port: '8080' },
        { protocol: 'tcp', listen_port: '443', target_address: '192.0.2.3', target_port: '8443' },
      ] }];
    },
  });
  const res = await agent.get(`${base}/forwards`);
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['br0']);
  assert.equal(res.body.length, 2);
  assert.equal(res.body[0].listenAddress, '192.0.2.1');
  assert.equal(res.body[0].network, 'br0');
  assert.equal(res.body[1].targetPort, '8443');
});

test('forward discovery reports connectivity failures rather than pretending no forwards exist', async () => {
  const { agent, base } = await setup({
    listNetworks: async () => [{ name: 'br0', managed: true }],
    listNetworkForwards: async () => { throw Object.assign(new Error('unavailable'), { statusCode: 502, expose: true }); },
  });
  assert.equal((await agent.get(`${base}/forwards`)).status, 502);
});
