import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';
import { attachWebSocket } from '../lib/wsHub.js';

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('streamed line\n')); c.emit('close', 0, null); });
  return c;
}

async function server() {
  const cdir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(cdir, 'config.json');
  const usersPath = join(cdir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  const runsDir = await mkdtemp(join(tmpdir(), 'runs-'));
  const app = createApp({ configPath, usersPath, runsDir, spawn: () => fakeChild() });
  const srv = http.createServer(app);
  attachWebSocket(srv, { runner: app.locals.runner, tickets: app.locals.tickets });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port };
}

// Minimal cookie-carrying fetch (Node global fetch + manual cookie jar).
// Use getSetCookie() to capture all Set-Cookie headers (acp + acp.sig for cookie-session).
async function loginAndTicket(port) {
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw' }) });
  const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const t = await fetch(`${base}/api/ws-ticket`, { headers: { cookie } });
  const { ticket } = await t.json();
  return { cookie, ticket };
}

test('ws streams run output after ticket auth', async () => {
  const { srv, port } = await server();
  try {
    const { cookie, ticket } = await loginAndTicket(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticket}`);
    await once(ws, 'open');
    const messages = [];
    ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
    await fetch(`http://127.0.0.1:${port}/api/run/adhoc`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ pattern: 'all', module: 'ping' }) });
    // wait until we see a status message
    for (let i = 0; i < 50 && !messages.some((m) => m.type === 'status'); i++)
      await new Promise((r) => setTimeout(r, 10));
    ws.close();
    assert.ok(messages.some((m) => m.type === 'line' && /streamed line/.test(m.line)));
    assert.ok(messages.some((m) => m.type === 'status' && m.status === 'success'));
  } finally { srv.close(); }
});

test('ws rejects a missing/invalid ticket', async () => {
  const { srv, port } = await server();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=bogus`);
    // A destroyed socket surfaces as either 'error' or 'close'; accept either.
    const result = await Promise.race([
      once(ws, 'error').then(([err]) => err),
      once(ws, 'close').then(() => new Error('closed')),
    ]);
    assert.ok(result instanceof Error);
  } finally { srv.close(); }
});
