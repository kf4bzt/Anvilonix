// A real bidirectional exchange on the console path, without opening a guest.
export function probeConsoleWebSocket({ origin, ticket, signal, timeoutMs = 5000, WebSocketCtor = WebSocket, nonce = crypto.randomUUID() }) {
  const started = Date.now();
  return new Promise(resolve => {
    let socket;
    let timer;
    let settled = false;
    const finish = (status, summary, extra = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (socket) { try { socket.close(); } catch { /* already closed */ } }
      resolve({ id: 'browser-websocket', label: 'Browser → proxy → dashboard', status, summary,
        checkedAt: new Date().toISOString(), durationMs: Date.now() - started, ...extra });
    };
    const abort = () => finish('skipped', 'The browser probe was cancelled.', { code: 'cancelled' });
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    const unavailable = () => finish('failed', 'The browser could not complete a WebSocket round trip on the console path.', {
      code: 'websocket_unavailable',
      evidence: ['A successful dashboard HTTP request does not establish that WebSocket upgrades work.'],
      nextAction: 'If using Nginx Proxy Manager, enable Websockets Support and save. Check /console forwarding, Upgrade/Connection headers, and proxy timeouts. Retry to rule out an expired ticket. The browser cannot identify the proxy’s exact HTTP rejection.',
    });
    try {
      const address = new URL('/console', origin);
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
      address.searchParams.set('ticket', ticket);
      socket = new WebSocketCtor(address.href);
      timer = setTimeout(unavailable, timeoutMs);
      socket.onopen = () => socket.send(JSON.stringify({ type: 'connection-doctor-ping', nonce }));
      socket.onmessage = event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'connection-doctor-pong' && message.nonce === nonce) {
          finish('passed', 'A bidirectional WebSocket exchange succeeded through this browser’s current connection.', {
            code: 'websocket_round_trip', evidence: ['The same /console upgrade path used by the console accepted a one-time ticket and returned the expected reply.'],
          });
        }
      };
      socket.onerror = unavailable;
      socket.onclose = unavailable;
    } catch { unavailable(); }
  });
}

export function formatConnectionReport(report) {
  const version = /^[0-9][0-9a-z.+-]{0,63}$/i.test(report.version || '') ? report.version : 'unknown';
  const lines = ['Incus Control — Connection Doctor', `Version: ${version}`,
    `Started: ${report.startedAt}`, `Completed: ${report.completedAt}`,
    'Redacted report: target names, addresses, credentials, tickets, and guest output are omitted.', ''];
  for (const stage of report.stages) {
    lines.push(`${stage.label}: ${stage.status}${stage.code ? ` (${stage.code})` : ''}`);
    lines.push(stage.summary);
    if (Number.isFinite(stage.durationMs)) lines.push(`Duration: ${stage.durationMs} ms`);
    for (const evidence of stage.evidence || []) lines.push(`Evidence: ${evidence}`);
    if (stage.nextAction) lines.push(`Next action: ${stage.nextAction}`);
    lines.push('');
  }
  return lines.join('\n');
}
