import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { once, EventEmitter } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { WebSocketServer } from 'ws';

import { buildExecRequest, bridgeConsole } from '../lib/incusExec.js';

test('buildExecRequest produces the interactive exec body', () => {
  const r = buildExecRequest({ command: ['sh', '-c', 'exec bash || exec sh'] });
  assert.deepEqual(r, {
    command: ['sh', '-c', 'exec bash || exec sh'],
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width: 80,
    height: 24,
  });
});

test('buildExecRequest honors explicit size', () => {
  const r = buildExecRequest({ command: ['sh'], width: 120, height: 40 });
  assert.equal(r.width, 120);
  assert.equal(r.height, 40);
});

// --- websocket certificate pinning -------------------------------------------------

async function startTlsWsServer({ keepOpen = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'exec-pin-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  const cert = readFileSync(join(dir, 'c.pem'));
  const key = readFileSync(join(dir, 'k.pem'));
  const fingerprint = new X509Certificate(cert).fingerprint256;
  const requests = [];
  const messages = [];
  const server = https.createServer({ cert, key });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    requests.push(req.url);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', data => messages.push(JSON.parse(data.toString())));
      if (!keepOpen) ws.close();
    });
  });
  server.on('request', (req, res) => { requests.push(req.url); res.end(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, wss, fingerprint, requests, messages, port: server.address().port };
}

async function runBridge({ port, fingerprint }) {
  const closes = [];
  const browserWs = { readyState: 1, close: (code, msg) => closes.push([code, msg]), on() {}, send() {} };
  await bridgeConsole({
    request: async () => ({ json: { metadata: { metadata: { fds: { 0: 'data-secret' } } }, operation: '/1.0/operations/x' } }),
    wsUrl: (op, secret) => `wss://127.0.0.1:${port}${op}/websocket?secret=${secret}`,
    creds: {}, fingerprint, name: 'c1', command: ['sh'], browserWs,
  });
  await new Promise((r) => setTimeout(r, 300));
}

test('bridgeConsole never sends the operation secret to a server with a mismatched certificate', async () => {
  const s = await startTlsWsServer();
  try {
    await runBridge({ port: s.port, fingerprint: 'aa'.repeat(32) });
    assert.deepEqual(s.requests, []);
  } finally { s.server.close(); s.server.closeAllConnections?.(); }
});

test('bridgeConsole connects when the certificate matches the pinned fingerprint', async () => {
  const s = await startTlsWsServer();
  try {
    await runBridge({ port: s.port, fingerprint: s.fingerprint });
    assert.equal(s.requests.length, 1);
    assert.match(s.requests[0], /secret=data-secret/);
  } finally { s.server.close(); s.server.closeAllConnections?.(); }
});


test('native serial console works without exec and queues initial terminal resize', { timeout: 5000 }, async () => {
  const server = await startTlsWsServer({ keepOpen: true });
  const browser = new EventEmitter();
  browser.readyState = 1;
  browser.send = () => {};
  browser.close = () => { browser.readyState = 3; browser.emit('close'); };
  const calls = [];
  let markReady;
  const ready = new Promise(resolve => { markReady = resolve; });
  try {
    await bridgeConsole({
      request: async request => {
        calls.push(request);
        return { json: { operation: '/1.0/operations/serial', metadata: { metadata: { fds: { 0: 'data', control: 'control' } } } } };
      },
      wsUrl: (operation, secret) => `wss://127.0.0.1:${server.port}${operation}/websocket?secret=${secret}`,
      creds: {}, fingerprint: server.fingerprint, name: 'vm', browserWs: browser,
      startPath: '/1.0/instances/vm/console', startBody: { width: 80, height: 24, type: 'console' },
      onReady: markReady,
    });
    browser.emit('message', Buffer.from(JSON.stringify({ resize: { cols: 120, rows: 40 } })), false);
    await ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(calls[0].path, '/1.0/instances/vm/console');
    assert.equal(calls[0].body.type, 'console');
    assert.equal(calls[0].body.command, undefined);
    assert.deepEqual(server.messages, [{ command: 'window-resize', args: { width: '120', height: '40' } }]);
  } finally {
    browser.close();
    for (const socket of server.wss.clients) socket.terminate();
    server.server.close();
    server.server.closeAllConnections?.();
  }
});

test('long setup errors fit the WebSocket close-reason limit', async () => {
  let reason;
  await bridgeConsole({ request: async () => { throw new Error('x'.repeat(300)); },
    browserWs: { readyState: 1, close: (_code, message) => { reason = message; } }, name: 'vm' });
  assert.ok(Buffer.byteLength(reason) <= 123);
});
