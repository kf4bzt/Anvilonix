import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export function formatWebhook(flavor, event) {
  const line = `[${event.severity}] ${event.title}${event.state === 'resolved' ? ' (resolved)' : ''} — ${event.message}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: event.state === 'resolved' ? 'resolved' : 'firing', severity: event.severity, title: event.title, message: event.message, serverId: event.serverId, ts: new Date().toISOString() };
}

export function formatDigestWebhook(flavor, digest) {
  const alertsLine = digest.alerts.total
    ? `${digest.alerts.total} active${digest.alerts.critical ? ` (${digest.alerts.critical} critical)` : ''}`
    : 'none active';
  const confidenceLine = digest.confidence ? `${digest.confidence.score}% (${digest.confidence.label})` : 'unavailable';
  const updatesLine = digest.outdatedServers ? `${digest.outdatedServers} server${digest.outdatedServers === 1 ? '' : 's'} outdated` : 'all up to date';
  const line = `Fleet health digest — ${digest.servers} servers, ${digest.instances} instances (${digest.running} running)\nAlerts: ${alertsLine}\nConfidence: ${confidenceLine}\nUpdates: ${updatesLine}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: 'digest', generatedAt: digest.generatedAt, servers: digest.servers, instances: digest.instances, running: digest.running, alerts: digest.alerts, confidence: digest.confidence, outdatedServers: digest.outdatedServers };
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

export function postDigestWebhook({ url, flavor, authHeader, authValue }, digest) {
  return sendJson(url, authHeader, authValue, JSON.stringify(formatDigestWebhook(flavor, digest)));
}
