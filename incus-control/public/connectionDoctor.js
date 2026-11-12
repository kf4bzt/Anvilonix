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

// Opt-in test of the actual interactive bridge. No raw console data or nonce
// leaves this helper. Serial sessions receive resize only, never typed input.
export function probeInteractiveConsole({ origin, ticket, nonce, signal, timeoutMs = 10000, WebSocketCtor = WebSocket }) {
  const started = Date.now();
  return new Promise(resolve => {
    let socket, timer, retry;
    let settled = false;
    let mode;
    let output = '';
    let attempts = 0;
    const decoder = new TextDecoder();
    const finish = (status, summary, extra = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(retry);
      signal?.removeEventListener('abort', abort);
      try { socket?.close(); } catch { /* already closed */ }
      resolve({ id: 'interactive-console', label: 'Interactive console session', status, summary,
        checkedAt: new Date().toISOString(), durationMs: Date.now() - started, ...extra });
    };
    const abort = () => finish('skipped', 'The console-session test was cancelled.', { code: 'cancelled' });
    const failed = () => {
      if (output.includes(`doctor-pong:${nonce}:`)) {
        finish('warning', 'The guest replied, but the requested terminal dimensions were not verified.', {
          code: 'console_resize_unverified', nextAction: 'Check that stty is available in the guest and that the console control channel accepts resize messages. This is not a fully verified session.',
        });
      } else finish('failed', mode === 'shell' ? 'The console channels opened, but the fixed guest response was not verified.' : 'The full console-session exchange did not complete.', {
        code: 'console_session_failed', nextAction: 'Review the other connection checks. Check the selected console mode, guest shell, agent, and Incus data/control WebSocket routing. No settings were changed.',
      });
    };
    const ping = () => {
      if (settled || mode !== 'shell' || attempts++ >= 3) return;
      socket.send(new TextEncoder().encode(`doctor-ping:${nonce}\n`));
      retry = setTimeout(ping, 750);
    };
    if (signal?.aborted) { abort(); return; }
    if (!/^[a-f0-9]{32}$/.test(nonce || '')) { failed(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const address = new URL('/console', origin);
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
      address.searchParams.set('ticket', ticket);
      socket = new WebSocketCtor(address.href);
      socket.binaryType = 'arraybuffer';
      timer = setTimeout(failed, timeoutMs);
      socket.onerror = failed;
      socket.onclose = event => event.code === 1013
        ? finish('warning', 'An active console or diagnostic already uses this instance.', { code: 'console_session_busy', nextAction: 'Close the active dashboard console and retry. No session was replaced.' }) : failed();
      socket.onmessage = event => {
        if (settled) return;
        if (typeof event.data === 'string') {
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message.type === 'ready') {
            mode = message.mode;
            socket.send(JSON.stringify({ resize: { cols: 128, rows: 36 } }));
            if (mode === 'shell') retry = setTimeout(ping, 150);
          } else if (message.type === 'diagnostic-resize-sent' && mode === 'serial') {
            finish('warning', 'Serial data and control channels opened and a resize frame was sent. Guest input was not tested.', {
              code: 'serial_channels_open', evidence: ['No text was typed into the serial console and access was not forced.'],
              nextAction: 'Connect normally to verify the guest’s serial login prompt and input. This limited result does not establish a full guest round trip.',
            });
          }
          return;
        }
        if (mode !== 'shell') return;
        output += decoder.decode(event.data, { stream: true });
        if (output.length > 8192) { failed(); return; }
        if (new RegExp(`doctor-pong:${nonce}:\\s*36\\s+128(?:\\s|$)`).test(output)) {
          finish('passed', 'The console data round trip and guest terminal resize were verified.', {
            code: 'console_session_verified', evidence: ['Both Incus console channels opened. A fixed guest response confirmed the requested terminal dimensions. Temporary session cleanup was requested after verification.'],
          });
        }
      };
    } catch { failed(); }
  });
}
