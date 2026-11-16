import { integration } from './_integration.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { createClient } from '../lib/client.js';

integration('Control log client keeps cookies server-side, obtains a fixed follow ticket and captures first output', async t => {
    let invalid = false, connected = 0; const requests = [];
    const server = http.createServer(async (req, res) => {
        let body = ''; for await (const chunk of req) body += chunk;
        requests.push({ method: req.method, path: req.url, cookie: req.headers.cookie, body });
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/login') { res.setHeader('Set-Cookie', 'control-session=server-only; HttpOnly'); res.end(JSON.stringify({ username: 'alice', role: 'admin' })); }
        else res.end(JSON.stringify({ ticket: invalid ? 'https://untrusted/ticket' : 'upstream-only-ticket' }));
    });
    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
        assert.equal(req.url, '/logs-follow?ticket=upstream-only-ticket');
        assert.equal(req.headers.cookie, 'control-session=server-only');
        assert.equal(req.headers.origin, `http://127.0.0.1:${server.address().port}`);
        wss.handleUpgrade(req, socket, head, peer => { connected++; peer.send(Buffer.from('first log output')); });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { for (const peer of wss.clients) peer.terminate(); wss.close(); server.close(); });
    const client = createClient(`http://127.0.0.1:${server.address().port}`);
    await client.login('alice', 'test-password');
    const socket = await client.logFollowSocket('lab', 'web');
    const message = once(socket, 'message');
    assert.equal((await message)[0].toString(), 'first log output');
    assert.deepEqual(requests[1], { method: 'POST', path: '/api/servers/lab/instances/web/logs/follow', cookie: 'control-session=server-only', body: '{}' });
    socket.close(); await once(socket, 'close');
    invalid = true;
    await assert.rejects(client.logFollowSocket('lab', 'web'), /Invalid upstream log ticket/);
    assert.equal(connected, 1);
});
