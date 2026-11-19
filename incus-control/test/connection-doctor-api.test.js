import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

const healthy = {
  serverInfo: async () => ({ auth: 'trusted' }),
  getInstance: async name => ({ name, type: 'virtual-machine', status: 'Running', config: { secret: 'SECRET' } }),
  execNonInteractive: async () => ({ returnCode: 0, stdout: 'incus-control-connection-ok\n' }),
};
async function fixture(client = healthy, users = []) {
  const { app } = await makeApp({ clientFactory: async () => client, users });
  const agent = await loggedInAgent(app);
  const { body } = await agent.post('/api/servers').send({ name: 'test', apiUrl: 'https://private.invalid', fingerprint: 'F' });
  return { app, agent, path: `/api/servers/${body.id}/connection-diagnostics` };
}

test('diagnostic routes enforce roles, target validation and report redaction', async () => {
  const { app, agent, path } = await fixture(healthy, [{ username: 'view', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'view');
  assert.equal((await request(app).post(path)).status, 401);
  assert.equal((await viewer.post(path).send({ instanceName: 'vm' })).status, 403);
  assert.equal((await agent.post(path).send({ instanceName: '../vm' })).status, 400);
  assert.equal((await agent.post('/api/servers/unknown/connection-diagnostics')).status, 404);
  const res = await agent.post(path).send({ instanceName: 'vm', command: ['arbitrary'] });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.body.stages.find(stage => stage.id === 'guest').status, 'passed');
  assert.ok(!JSON.stringify(res.body).includes('SECRET'));
  assert.ok(!JSON.stringify(res.body).includes('private.invalid'));
});

test('overlapping guest probes are rejected until the first finishes', async () => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const { agent, path } = await fixture({ ...healthy, execNonInteractive: async () => {
    entered(); await gate; return { returnCode: 0, stdout: 'incus-control-connection-ok' };
  } });
  const first = agent.post(path).send({ instanceName: 'vm' }).then(res => res);
  await started;
  assert.equal((await agent.post(path).send({ instanceName: 'vm' })).status, 409);
  release();
  assert.equal((await first).status, 200);
});


