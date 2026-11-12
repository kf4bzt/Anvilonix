import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';
import { attachConsole } from '../lib/consoleWs.js';
import { probeConsoleWebSocket } from '../public/connectionDoctor.js';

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
  assert.equal((await request(app).post('/api/connection-diagnostics/websocket-ticket')).status, 401);
  assert.equal((await request(app).post(path)).status, 401);
  assert.equal((await viewer.post('/api/connection-diagnostics/websocket-ticket')).status, 403);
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

async function listening(server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return server.address().port;
}

test('console-path probe passes through a working proxy and detects dropped upgrades without touching Incus', { timeout: 8000 }, async () => {
  const { app, agent } = await fixture();
  let upstreamReads = 0;
  const dashboard = http.createServer(app);
  const wss = attachConsole(dashboard, { tickets: app.locals.consoleTickets,
    getServerStore: () => { upstreamReads++; throw new Error('must not read Incus settings'); },
    loadCreds: () => { upstreamReads++; throw new Error('must not read client credentials'); },
  });
  const dashboardPort = await listening(dashboard);
  let upgradesEnabled = true;
  const sockets = new Set();
  const proxy = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  proxy.on('upgrade', (req, socket, head) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    if (!upgradesEnabled) { socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'); return; }
    const upstream = net.connect(dashboardPort, '127.0.0.1', () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([key, value]) => `${key}: ${value}`).join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
  });
  const proxyPort = await listening(proxy);
  const ticket = async () => (await agent.post('/api/connection-diagnostics/websocket-ticket')).body.ticket;
  try {
    const token = await ticket();
    const passed = await probeConsoleWebSocket({ origin: `http://127.0.0.1:${proxyPort}`, ticket: token, WebSocketCtor: WebSocket, timeoutMs: 1500 });
    assert.equal(passed.status, 'passed');
    assert.equal(upstreamReads, 0);
    assert.equal(app.locals.consoleTickets.peek(token), null);
    const malformed = new WebSocket(`ws://127.0.0.1:${dashboardPort}/console?ticket=${await ticket()}`);
    malformed.on('error', () => {});
    const rejected = once(malformed, 'close');
    await once(malformed, 'open');
    malformed.send(JSON.stringify({ type: 'connection-doctor-ping', nonce: ['invalid-type'] }));
    assert.equal((await rejected)[0], 1008);
    assert.equal(upstreamReads, 0);
    upgradesEnabled = false;
    const failed = await probeConsoleWebSocket({ origin: `http://127.0.0.1:${proxyPort}`, ticket: await ticket(), WebSocketCtor: WebSocket, timeoutMs: 1500 });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.code, 'websocket_unavailable');
    assert.match(failed.nextAction, /Websockets Support and save/);
    assert.equal(upstreamReads, 0);
    assert.ok(!JSON.stringify(failed).includes(token));
  } finally {
    for (const socket of sockets) socket.destroy();
    for (const socket of wss.clients) socket.terminate();
    wss.close(); proxy.close(); dashboard.close();
    dashboard.closeAllConnections?.(); proxy.closeAllConnections?.();
  }
});
