import test from 'node:test';
import assert from 'node:assert/strict';
import { createConsoleSessionRegistry, consoleProbeCommand } from '../lib/consoleSessionRegistry.js';
import { probeInteractiveConsole } from '../public/connectionDoctor.js';
import { makeApp, loggedInAgent } from './_agent.js';

const nonce = 'ab'.repeat(16);
class Socket {
  static latest;
  constructor() { Socket.latest = this; this.sent = []; }
  send(data) { this.sent.push(data); }
  close() { this.onclose?.({ code: 1000 }); }
}

test('session leases allow normal consoles but protect exclusive probes and release idempotently', () => {
  const sessions = createConsoleSessionRegistry();
  const a = sessions.acquire('s', 'vm'), b = sessions.acquire('s', 'vm');
  assert.equal(sessions.acquire('s', 'vm', true), null);
  a(); a(); assert.equal(sessions.busy('s', 'vm'), true);
  b(); const probe = sessions.acquire('s', 'vm', true);
  assert.equal(sessions.acquire('s', 'vm'), null);
  assert.equal(sessions.acquire('s', 'vm', true), null);
  probe(); assert.equal(sessions.busy('s', 'vm'), false);
});

test('probe script accepts only a server nonce and performs fixed terminal operations', () => {
  const command = consoleProbeCommand(nonce);
  assert.deepEqual(command.slice(0, 2), ['/bin/sh', '-c']);
  assert.match(command[2], /stty size/);
  assert.match(command[2], /1 2 3/);
  assert.throws(() => consoleProbeCommand('$(arbitrary-command)'), /invalid diagnostic nonce/);
});

test('shell probes require the matching response and confirmed dimensions, not an echo', async () => {
  const checking = probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket, timeoutMs: 500 });
  const socket = Socket.latest;
  socket.onmessage({ data: JSON.stringify({ type: 'ready', mode: 'shell' }) });
  socket.onmessage({ data: new TextEncoder().encode(`doctor-ping:${nonce}\r\n`).buffer });
  socket.onmessage({ data: new TextEncoder().encode(`doctor-pong:${nonce}:36 128\r\n`).buffer });
  const result = await checking;
  assert.equal(result.status, 'passed');
  assert.ok(!JSON.stringify(result).includes(nonce));
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('serial probes write resize only and report limited evidence', async () => {
  const checking = probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket });
  const socket = Socket.latest;
  socket.onmessage({ data: JSON.stringify({ type: 'ready', mode: 'serial' }) });
  socket.onmessage({ data: JSON.stringify({ type: 'diagnostic-resize-sent' }) });
  const result = await checking;
  assert.equal(result.status, 'warning');
  assert.equal(result.code, 'serial_channels_open');
  assert.equal(socket.sent.length, 1);
  assert.equal(JSON.parse(socket.sent[0]).resize.cols, 128);
});

test('failed, busy, cancelled and timed-out probes cannot report full success', async () => {
  const failed = probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket });
  Socket.latest.onclose({ code: 1006 }); assert.equal((await failed).status, 'failed');
  const busy = probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket });
  Socket.latest.onclose({ code: 1013 }); assert.equal((await busy).code, 'console_session_busy');
  const controller = new AbortController();
  const cancelled = probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket, signal: controller.signal });
  controller.abort(); assert.equal((await cancelled).status, 'skipped');
  const timeout = await probeInteractiveConsole({ origin: 'https://example.test', ticket: 'PRIVATE', nonce, WebSocketCtor: Socket, timeoutMs: 5 });
  assert.equal(timeout.status, 'failed');
});

test('full-session tickets enforce roles, state, modes, and active-session protection', async () => {
  let status = 'Running';
  const { app } = await makeApp({ users: [{ username: 'view', role: 'viewer' }], clientFactory: async () => ({
    getInstance: async name => ({ name, status, config: {} }),
  }) });
  const admin = await loggedInAgent(app);
  const { body } = await admin.post('/api/servers').send({ name: 'test', apiUrl: 'https://test.invalid', fingerprint: 'F' });
  const path = `/api/servers/${body.id}/instances/vm/console-diagnostic-ticket`;
  const viewer = await loggedInAgent(app, 'pw', 'view');
  assert.equal((await viewer.post(path)).status, 403);
  assert.equal((await admin.post(path).send({ mode: 'arbitrary' })).status, 400);
  const release = app.locals.consoleSessions.acquire(body.id, 'vm');
  assert.equal((await admin.post(path)).body.code, 'console_session_busy');
  release(); status = 'Stopped';
  assert.equal((await admin.post(path)).body.code, 'instance_not_running');
  status = 'Running';
  const ticket = await admin.post(path).send({ mode: 'shell', command: ['arbitrary'] });
  assert.equal(ticket.status, 200);
  const bound = app.locals.consoleTickets.consume(ticket.body.ticket);
  assert.equal(bound.kind, 'console-session-doctor');
  assert.equal(bound.nonce, ticket.body.nonce);
  assert.equal(bound.command, undefined);
});
