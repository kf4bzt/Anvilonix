import { Router } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value) && !value.includes('..');
const cookies = req => (req.headers.cookie || '').split(';').map(value => value.trim())
    .filter(value => value.startsWith('anvilonix-dashboard=') || value.startsWith('anvilonix-dashboard.sig='))
    .sort().join(';');
const equal = (a, b) => {
    const left = Buffer.from(a), right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
};

// Browser tickets are single-use and bound to the signed-in session and origin.
// Control cookies and its console ticket never leave this process.
export function createLogFollowGateway({ audit, clock = Date.now, checkIntervalMs = 15000,
    maxDurationMs = 20 * 60000, connectTimeoutMs = 15000, maxActive = 16, maxBytes = 8 * 1024 * 1024 } = {}) {
    const router = Router(), pending = new Map(), active = new Map();
    const clean = () => {
        for (const [key, item] of pending) {
            if (item.expires <= clock() || item.session.revoked || item.session.expires <= clock()) pending.delete(key);
        }
    };
    async function identity(session) {
        if (session.revoked || session.expires <= clock()) throw new Error('Session ended');
        const user = await session.control.request('/api/me');
        if (user.role !== 'admin' || user.username !== session.user.username) throw new Error('Permission changed');
    }
    router.post('/servers/:serverId/instances/:name/logs/follow', async (req, res, next) => {
        try {
            clean();
            const { serverId, name } = req.params, session = req.dashboard;
            if (!valid(serverId) || !valid(name)) return res.status(400).json({ error: 'Invalid instance identifier' });
            if (pending.size >= 100 || [...pending.values()].filter(item => item.session === session).length >= 2) {
                return res.status(429).json({ error: 'Too many pending log connections' });
            }
            const instance = await session.control.request(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}`);
            if (instance.status !== 'Running') return res.status(409).json({ error: 'Start the instance before following live console output' });
            const ticket = randomBytes(32).toString('base64url');
            pending.set(ticket, { session, serverId, name, cookie: cookies(req),
                origin: `${req.protocol}://${req.get('host')}`, expires: clock() + 30000 });
            res.json({ ticket, expiresIn: 30 });
        } catch (error) { next(error); }
    });

    async function bridge(browser, bound) {
        let upstream, interval, deadline, startup, finish, ended = false, checking = false, outputBytes = 0;
        const closeSocket = (socket, code, reason) => {
            if (!socket) return;
            if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
            else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
        };
        const end = (code = 1000, reason = 'Log follow ended. Resume to reconnect.') => {
            if (ended) return;
            ended = true;
            clearInterval(interval); clearTimeout(deadline); clearTimeout(startup);
            active.delete(browser);
            closeSocket(browser, code, reason); closeSocket(upstream, 1000, '');
            if (finish) Promise.resolve(finish()).catch(() => {});
        };
        browser.on('error', () => end());
        browser.on('close', () => end());
        browser.on('message', () => end(1008, 'Log follow is read-only.'));
        startup = setTimeout(() => end(1011, 'Log connection timed out. Resume to retry.'), connectTimeoutMs);
        startup.unref();
        deadline = setTimeout(() => end(1000, 'Log session limit reached. Resume to reconnect.'), maxDurationMs);
        deadline.unref();
        try {
            await identity(bound.session);
            if (ended) return;
            finish = await audit?.(bound.session, bound.serverId, bound.name);
            if (ended) { await finish?.(); return; }
            upstream = await bound.session.control.logFollowSocket(bound.serverId, bound.name);
            upstream.on('error', () => end(1011, 'Live logs unavailable. Check Control and the instance console.'));
            if (ended) { closeSocket(upstream, 1000, ''); return; }
            upstream.on('close', () => end(1000, 'Live logs disconnected. Resume to reconnect.'));
            upstream.on('message', data => {
                if (ended || browser.readyState !== WebSocket.OPEN) return;
                outputBytes += data.length;
                if (outputBytes > maxBytes) { end(1009, 'Log session output limit reached. Resume to reconnect.'); return; }
                if (browser.bufferedAmount > 1024 * 1024 || data.length > 65536) {
                    end(1009, 'Log viewer fell behind. Resume to reconnect.'); return;
                }
                // Output is always binary; text frames are reserved for our ready notice.
                browser.send(data, { binary: true });
            });
            const ready = () => {
                if (ended) return;
                clearTimeout(startup);
                browser.send(JSON.stringify({ type: 'ready' }));
            };
            if (upstream.readyState === WebSocket.OPEN) ready();
            else if (upstream.readyState === WebSocket.CONNECTING) upstream.once('open', ready);
            else { end(1011, 'Live logs unavailable. Resume to retry.'); return; }
            interval = setInterval(async () => {
                if (checking || ended) return;
                checking = true;
                try { await identity(bound.session); }
                catch { end(1008, 'Session or permission ended. Sign in again.'); }
                finally { checking = false; }
            }, checkIntervalMs);
            interval.unref();
        } catch { end(1011, 'Live logs unavailable. Check Control and the instance console.'); }
    }
    function attach(server) {
        const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
        server.on('upgrade', (req, socket, head) => {
            let url;
            try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
            if (url.pathname !== '/workspace/logs-follow') return;
            clean();
            const key = url.searchParams.get('ticket'), bound = pending.get(key);
            if (!bound || req.headers.origin !== bound.origin || !bound.cookie || !equal(cookies(req), bound.cookie)
                || bound.session.revoked || bound.session.expires <= clock()) { socket.destroy(); return; }
            pending.delete(key);
            if (active.size >= maxActive || [...active.values()].filter(session => session === bound.session).length >= 2) {
                socket.destroy(); return;
            }
            wss.handleUpgrade(req, socket, head, browser => {
                active.set(browser, bound.session);
                void bridge(browser, bound);
            });
        });
        server.on('close', () => { for (const browser of active.keys()) browser.terminate(); pending.clear(); wss.close(); });
        return wss;
    }
    return { router, attach };
}
