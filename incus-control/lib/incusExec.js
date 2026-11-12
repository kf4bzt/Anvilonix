import { WebSocket } from 'ws';
import { normalizeFingerprint, createPinnedAgent } from './incusTransport.js';

export function buildExecRequest({ command, width = 80, height = 24 }) {
  return {
    command,
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width,
    height,
  };
}

// Bridge a browser WebSocket to an Incus interactive exec session.
// wsUrl(operation, secret) -> full wss URL; creds = { cert, key }; request = the fingerprint-pinning transport.
export async function bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs, startPath, startBody, onReady, onOperation, onResizeSent, requireControl = false }) {
  const failed = (msg) => {
    // WebSocket close reasons are limited to 123 UTF-8 bytes.
    let reason = String(msg);
    while (Buffer.byteLength(reason) > 123) reason = reason.slice(0, -1);
    if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, reason);
  };

  let start;
  try {
    const path = startPath || `/1.0/instances/${encodeURIComponent(name)}/exec`;
    const body = startBody || buildExecRequest({ command });
    start = await request({ method: 'POST', path, body });
  } catch (e) { failed((e && e.message) || 'exec failed'); return; }

  const json = start.json || {};
  if (json.type === 'error') { failed(json.error || 'exec failed'); return; }
  const operation = json.operation;
  const fds = json.metadata && json.metadata.metadata && json.metadata.metadata.fds;
  if (!operation || !fds || !fds['0']) { failed('exec did not return a websocket'); return; }

  onOperation?.(operation);
  if (browserWs.readyState !== WebSocket.OPEN) return;
  if (requireControl && !fds.control) { failed('Incus did not provide a console control socket.'); return; }

  const want = normalizeFingerprint(fingerprint);
  // The pinned agent verifies the server certificate during the TLS handshake, before the
  // upgrade request (which carries the operation secret in its URL) is ever written.
  const openIncusWs = (secret) => {
    const ws = new WebSocket(wsUrl(operation, secret), {
      cert: creds.cert, key: creds.key, rejectUnauthorized: false, agent: createPinnedAgent(want),
      handshakeTimeout: 15000,
    });
    ws.on('upgrade', (res) => {
      const got = normalizeFingerprint(res.socket.getPeerCertificate && res.socket.getPeerCertificate().fingerprint256);
      if (!want || got !== want) ws.terminate();
    });
    return ws;
  };

  const dataWs = openIncusWs(fds['0']);
  const ctrlWs = fds.control ? openIncusWs(fds.control) : null;

  const closeAll = () => {
    for (const w of [dataWs, ctrlWs, browserWs]) {
      try { if (w && (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING)) w.close(); } catch { /* ignore */ }
    }
  };

  dataWs.on('message', (buf) => { if (browserWs.readyState === WebSocket.OPEN) browserWs.send(buf); });
  dataWs.on('close', closeAll);
  dataWs.on('error', () => { failed('Unable to connect to the Incus console data socket.'); closeAll(); });

  // The control socket MUST have an 'error' listener: a 'ws' error with zero
  // listeners throws and would crash the whole process (not just this session).
  let pendingResize = null;
  const sendResize = () => {
    if (pendingResize && ctrlWs?.readyState === WebSocket.OPEN) {
      const resize = pendingResize;
      pendingResize = null;
      ctrlWs.send(JSON.stringify({ command: 'window-resize', args: resize }), error => {
        if (error) { failed('Unable to write to the Incus console control socket.'); closeAll(); }
        else onResizeSent?.(resize);
      });
    }
  };
  const ready = () => {
    if (dataWs.readyState === WebSocket.OPEN && (!ctrlWs || ctrlWs.readyState === WebSocket.OPEN) && browserWs.readyState === WebSocket.OPEN) {
      sendResize();
      onReady?.();
    }
  };
  dataWs.on('open', ready);
  if (ctrlWs) {
    ctrlWs.on('open', ready);
    ctrlWs.on('close', closeAll);
    ctrlWs.on('error', () => { failed('Unable to connect to the Incus console control socket.'); closeAll(); });
  }

  browserWs.on('message', (data, isBinary) => {
    if (isBinary) { if (dataWs.readyState === WebSocket.OPEN) dataWs.send(data); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg?.resize) {
      pendingResize = { width: String(msg.resize.cols), height: String(msg.resize.rows) };
      sendResize();
    }
  });
  browserWs.on('close', closeAll);
  browserWs.on('error', closeAll);

  // If the browser already went away during setup (exec POST + WS dials), its
  // 'close' fired before these listeners existed — tear the Incus sockets down now.
  if (browserWs.readyState === WebSocket.CLOSING || browserWs.readyState === WebSocket.CLOSED) closeAll();
}
