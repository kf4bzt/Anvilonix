import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export function formatWebhook(flavor, event) {
  const line = `[${event.severity}] ${event.title}${event.state === 'resolved' ? ' (resolved)' : ''} — ${event.message}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: event.state === 'resolved' ? 'resolved' : 'firing', severity: event.severity, title: event.title, message: event.message, serverId: event.serverId, ts: new Date().toISOString() };
}

export function postWebhook({ url, flavor, authHeader, authValue }, event) {
  const body = JSON.stringify(formatWebhook(flavor, event));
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
