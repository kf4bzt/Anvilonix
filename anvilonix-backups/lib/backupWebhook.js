import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

// Near-verbatim port of incus-control's lib/alertWebhook.js, adapted to
// backup-run events instead of alert events — proven shape, not redesigned.
export function formatWebhook(flavor, event) {
  const kind = event.kind || 'backup'; // snapshot runs (Phase 11) pass kind: 'snapshot' so a message can tell the two apart
  const line = event.status === 'failed'
    ? `[FAILED] ${kind} for ${event.instance} on ${event.sourceName} — ${event.error}`
    : `[OK] ${kind} for ${event.instance} on ${event.sourceName} — ${event.name}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: event.status, kind, sourceId: event.sourceId, sourceName: event.sourceName, instance: event.instance, name: event.name, error: event.error, ts: new Date().toISOString() };
}

function sendJson(url, authHeader, authValue, body) {
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: `${u.pathname}${u.search}`, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(authHeader && authValue ? { [authHeader]: authValue } : {}) },
    }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode < 400 ? resolve() : reject(Object.assign(new Error(`webhook responded ${res.statusCode}`), { expose: true }))));
    });
    req.on('error', (e) => { e.expose = true; reject(e); });
    req.setTimeout(8000, () => req.destroy(new Error('webhook timed out')));
    req.write(body); req.end();
  });
}

export function postWebhook({ url, flavor, authHeader, authValue }, event) {
  return sendJson(url, authHeader, authValue, JSON.stringify(formatWebhook(flavor, event)));
}
