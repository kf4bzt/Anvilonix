import { WebSocketServer, WebSocket } from 'ws';
import { URL } from 'node:url';
import { createHttpsTransport } from './incusTransport.js';
import { bridgeConsole } from './incusExec.js';
import { createConsoleSession } from './consoleSession.js';
import { createConsoleSessionRegistry, consoleProbeCommand } from './consoleSessionRegistry.js';

// Exec whatever shell the guest actually has. `command -v` resolves the first
// existing shell's path (no failed `exec`, which would exit a non-interactive shell
// with 127 before any fallback — the bug that broke Alpine, which has no bash).
export const CONSOLE_COMMAND = ['sh', '-c', 'exec "$(command -v bash || command -v ash || command -v sh)"'];

export function attachConsole(server, { tickets, getServerStore, loadCreds, consoleSessions = createConsoleSessionRegistry(), path = '/console' }) {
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
    // Attach an 'error' listener BEFORE any await: a 'ws' error with zero listeners
    // throws and would crash the whole process during the async setup window.
    browserWs.on('error', () => { try { browserWs.close(); } catch { /* ignore */ } });
    if (bound.kind === 'connection-doctor') {
      // Probe the real console upgrade route without touching Incus or a guest.
      const timer = setTimeout(() => browserWs.close(1000, 'Diagnostic probe timed out'), 7000);
      timer.unref?.();
      browserWs.on('close', () => clearTimeout(timer));
      browserWs.on('message', (data, binary) => {
        if (browserWs.readyState !== WebSocket.OPEN) return;
        if (binary || data.length > 256) { browserWs.close(1008, 'Invalid diagnostic message'); return; }
        let message;
        try { message = JSON.parse(data.toString()); } catch { browserWs.close(1008, 'Invalid diagnostic message'); return; }
        if (message.type !== 'connection-doctor-ping' || typeof message.nonce !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(message.nonce)) {
          browserWs.close(1008, 'Invalid diagnostic message'); return;
        }
        browserWs.send(JSON.stringify({ type: 'connection-doctor-pong', nonce: message.nonce }));
        browserWs.close(1000, 'Diagnostic complete');
      });
      return;
    }
    const probe = bound.kind === 'console-session-doctor';
    const release = consoleSessions.acquire(bound.serverId, bound.name, probe);
    if (!release) { browserWs.close(1013, 'An active console or diagnostic already uses this instance.'); return; }
    let probeTimer;
    let request;
    let operation;
    let cancellationSent = false;
    const cancelProbeOperation = () => {
      if (!probe || !request || !operation || cancellationSent) return;
      cancellationSent = true;
      request({ method: 'DELETE', path: operation }).catch(() => {});
    };
    browserWs.on('close', () => { clearTimeout(probeTimer); release(); cancelProbeOperation(); });
    if (probe) {
      probeTimer = setTimeout(() => browserWs.close(1011, 'Console diagnostic timed out'), 12000);
      probeTimer.unref?.();
    }
    try {
      const entry = await getServerStore().get(bound.serverId);
      if (!entry) { browserWs.close(1011, 'unknown server'); return; }
      if (browserWs.readyState !== WebSocket.OPEN) return;
      const creds = await loadCreds();
      if (browserWs.readyState !== WebSocket.OPEN) return;
      const base = new URL(entry.apiUrl);
      request = createHttpsTransport({ apiUrl: entry.apiUrl, fingerprint: entry.fingerprint, clientCert: creds.cert, clientKey: creds.key });
      const wsUrl = (operation, secret) => `wss://${base.hostname}:${base.port || 8443}${operation}/websocket?secret=${secret}`;
      const session = createConsoleSession({ request, name: bound.name, mode: bound.mode });
      await bridgeConsole({ request: session.request, wsUrl, creds, fingerprint: entry.fingerprint,
        name: bound.name, command: probe ? consoleProbeCommand(bound.nonce) : CONSOLE_COMMAND, browserWs,
        requireControl: probe,
        onOperation: value => {
          if (probe && /^\/1\.0\/operations\/[a-zA-Z0-9-]+$/.test(value)) operation = value;
          if (browserWs.readyState !== WebSocket.OPEN) cancelProbeOperation();
        },
        onResizeSent: probe ? () => { if (browserWs.readyState === WebSocket.OPEN) browserWs.send(JSON.stringify({ type: 'diagnostic-resize-sent' })); } : undefined,
        startPath: session.startPath, startBody: session.startBody,
        onReady: () => browserWs.send(JSON.stringify({ type: 'ready', mode: session.mode, fallback: session.fallback })),
      });
    } catch {
      if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, 'Console setup failed. Check the server connection and credentials.');
    }
  });

  return wss;
}
