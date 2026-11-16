import { integration } from './_integration.js';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import request from 'supertest';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { createLogFollowGateway } from '../lib/logFollowGateway.js';

async function until(check) {
    const deadline = Date.now() + 3000;
    while (!check()) { if (Date.now() > deadline) assert.fail('Timed out waiting for log connection state'); await new Promise(resolve => setTimeout(resolve, 10)); }
}
async function rejected(socket) {
    let opened = false; socket.on('open', () => { opened = true; }); socket.on('error', () => {});
    await new Promise(resolve => socket.once('close', resolve)); assert.equal(opened, false);
}
async function setup(t, options = {}) {
    let role = 'admin', now = Date.now(), status = 'Running', username = 'alice', release;
    const counts = { opened: 0, closed: 0, input: 0, audit: 0, auditClosed: 0, requested: 0, socketClosed: 0 };
    const upstreamServer = http.createServer(), upstreamWss = new WebSocketServer({ server: upstreamServer });
    upstreamWss.on('connection', socket => {
        counts.opened++; socket.send(Buffer.from('first output ✓\n'));
        socket.on('message', () => counts.input++); socket.on('close', () => counts.closed++);
    });
    await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
    const session = { user: { username: 'alice' }, expires: now + 60000,
        control: { request: async path => path === '/api/me' ? { username, role } : { status },
            async logFollowSocket() {
                counts.requested++;
                if (options.delayed) await new Promise(resolve => { release = resolve; });
                const socket = new WebSocket(`ws://127.0.0.1:${upstreamServer.address().port}`);
                socket.on('error', () => {}); socket.on('close', () => counts.socketClosed++); return socket;
            } } };
    const app = express(); app.use((req, res, next) => { req.dashboard = session; next(); });
    const gateway = createLogFollowGateway({ clock: () => now, checkIntervalMs: 20,
        audit: async () => { counts.audit++; return () => { counts.auditClosed++; }; }, ...options });
    app.use('/api/workspace', gateway.router);
    const server = http.createServer(app), wss = gateway.attach(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`, cookie = 'anvilonix-dashboard=local; anvilonix-dashboard.sig=signed';
    const issue = () => request(server).post('/api/workspace/servers/lab/instances/web/logs/follow').set('Cookie', cookie);
    const ticket = async () => { const response = await issue().expect(200); assert.equal(response.body.expiresIn, 30); return response.body.ticket; };
    const dial = (key, { from = origin, auth = cookie } = {}) => new WebSocket(`${origin.replace('http:', 'ws:')}/workspace/logs-follow?ticket=${key}`, { origin: from, headers: { cookie: auth } });
    t.after(() => {
        release?.(); for (const socket of [...wss.clients, ...upstreamWss.clients]) socket.terminate();
        server.closeAllConnections?.(); upstreamServer.closeAllConnections?.(); server.close(); upstreamServer.close(); upstreamWss.close();
    });
    return { issue, ticket, dial, counts, session, wss, upstreamWss,
        role: value => { role = value; }, username: value => { username = value; }, status: value => { status = value; },
        advance: value => { now += value; }, release: () => release?.() };
}
async function live(x) {
    const socket = x.dial(await x.ticket()), messages = [];
    socket.on('message', (data, binary) => messages.push({ text: data.toString(), binary }));
    await once(socket, 'open'); await until(() => messages.some(message => message.text.includes('first output')));
    return { socket, messages };
}

integration('log tickets bind origin/cookie and are one-use; early output is not lost', async t => {
    const x = await setup(t), ticket = await x.ticket();
    assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
    await rejected(x.dial(ticket, { from: 'https://other.test' }));
    await rejected(x.dial(ticket, { auth: 'anvilonix-dashboard=other' }));
    assert.equal(x.counts.opened, 0);
    const socket = x.dial(ticket), messages = [];
    socket.on('message', (data, binary) => messages.push({ text: data.toString(), binary }));
    await once(socket, 'open'); await until(() => messages.some(message => message.text.includes('first output ✓')));
    assert.ok(messages.some(message => !message.binary && JSON.parse(message.text).type === 'ready'));
    assert.ok(messages.some(message => message.binary && message.text === 'first output ✓\n'));
    await rejected(x.dial(ticket)); socket.close(); await once(socket, 'close');
    await until(() => x.counts.auditClosed === 1 && x.counts.closed === 1);
});
integration('typed input closes the read-only stream without reaching Control', async t => {
    const x = await setup(t), { socket } = await live(x);
    socket.send(Buffer.from('reboot\n')); const [code] = await once(socket, 'close');
    assert.equal(code, 1008); await until(() => x.counts.closed === 1);
    assert.equal(x.counts.input, 0);
});
for (const change of ['revoked', 'role', 'username', 'expired']) {
    integration(`an active log stream closes after ${change} session authorization`, async t => {
        const x = await setup(t), { socket } = await live(x);
        if (change === 'revoked') x.session.revoked = true;
        if (change === 'role') x.role('viewer');
        if (change === 'username') x.username('someone-else');
        if (change === 'expired') x.advance(61000);
        const [code] = await once(socket, 'close'); assert.equal(code, 1008);
        await until(() => x.counts.auditClosed === 1 && x.counts.closed === 1);
    });
}
integration('expired tickets and stopped instances cannot start live follow', async t => {
    const x = await setup(t), ticket = await x.ticket(); x.advance(31000);
    await rejected(x.dial(ticket)); x.status('Stopped'); await x.issue().expect(409);
    assert.equal(x.counts.requested, 0);
});
integration('pending and active connection limits bound per-session resources', async t => {
    const x = await setup(t, { maxActive: 1 });
    const first = await x.ticket(), second = await x.ticket(); await x.issue().expect(429);
    const socket = x.dial(first); await once(socket, 'open'); await until(() => x.counts.opened === 1);
    await rejected(x.dial(second)); assert.equal(x.counts.opened, 1); socket.close();
});
integration('closing while upstream connection is pending cleans up the late socket and audit', async t => {
    const x = await setup(t, { delayed: true }), socket = x.dial(await x.ticket());
    await once(socket, 'open'); await until(() => x.counts.requested === 1);
    socket.close(); await once(socket, 'close'); x.release();
    await until(() => x.counts.auditClosed === 1 && x.counts.socketClosed === 1);
    assert.ok([...x.upstreamWss.clients].every(client => client.readyState !== WebSocket.OPEN));
});
integration('slow readers are disconnected rather than accumulating unbounded output', async t => {
    const x = await setup(t), { socket } = await live(x);
    Object.defineProperty([...x.wss.clients][0], 'bufferedAmount', { get: () => 2 * 1024 * 1024 });
    [...x.upstreamWss.clients][0].send('more output');
    const [code] = await once(socket, 'close'); assert.equal(code, 1009);
});
integration('log sessions end at their configured duration limit', async t => {
    const x = await setup(t, { maxDurationMs: 1000 }), { socket } = await live(x);
    const [code] = await once(socket, 'close'); assert.equal(code, 1000);
});

integration('a noisy stream closes at its total output budget', async t => {
    const x = await setup(t, { maxBytes: 32 }), { socket } = await live(x);
    [...x.upstreamWss.clients][0].send('x'.repeat(32));
    const [code] = await once(socket, 'close'); assert.equal(code, 1009);
});
