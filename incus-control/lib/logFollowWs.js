import { WebSocketServer, WebSocket } from 'ws';
import { URL } from 'node:url';
import { createHttpsTransport } from './incusTransport.js';
import { bridgeConsole } from './incusExec.js';

// Bridge a browser WebSocket to an Incus instance's live console device (read-only follow).
export function attachLogFollow(server, { tickets, getServerStore, loadCreds, path = '/logs-follow' }) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== path) return; // not ours — leave for other listeners
    const bound = tickets.consume(url.searchParams.get('ticket'));
    if (!bound) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, bound));
  });

  wss.on('connection', async (browserWs, bound) => {
    // 'error' listener BEFORE any await: a zero-listener ws error crashes the process.
    browserWs.on('error', () => { try { browserWs.close(); } catch { /* ignore */ } });
    try {
      const entry = await getServerStore().get(bound.serverId);
      if (!entry) { browserWs.close(1011, 'unknown server'); return; }
      const creds = await loadCreds();
      const base = new URL(entry.apiUrl);
      const request = createHttpsTransport({ apiUrl: entry.apiUrl, fingerprint: entry.fingerprint, clientCert: creds.cert, clientKey: creds.key });
      const wsUrl = (operation, secret) => `wss://${base.hostname}:${base.port || 8443}${operation}/websocket?secret=${secret}`;
      await bridgeConsole({
        request, wsUrl, creds, fingerprint: entry.fingerprint, name: bound.name, browserWs,
        startPath: `/1.0/instances/${encodeURIComponent(bound.name)}/console`,
        startBody: { width: 80, height: 25, type: 'console' },
      });
    } catch (e) {
      if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, (e && e.message) || 'log follow error');
    }
  });

  return wss;
}
