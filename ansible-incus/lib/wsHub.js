import { WebSocketServer, WebSocket } from 'ws';

export function attachWebSocket(server, { runner, tickets, path = '/ws' }) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== path) return; // not ours — leave for other listeners
    const ticket = url.searchParams.get('ticket');
    if (!ticket || !tickets.consume(ticket)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const broadcast = (obj) => {
    const data = JSON.stringify(obj);
    for (const client of wss.clients) if (client.readyState === WebSocket.OPEN) client.send(data);
  };
  const onLine = (m) => broadcast({ type: 'line', ...m });
  const onStatus = (m) => broadcast({ type: 'status', ...m });
  runner.on('line', onLine);
  runner.on('status', onStatus);

  return wss;
}
