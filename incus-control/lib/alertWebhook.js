import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export const FLAVORS = ['generic', 'slack', 'discord', 'ntfy'];
export const SEVERITIES = ['info', 'warning', 'critical'];

// Whether an event reaches the webhook: its severity must be at least the webhook's
// minimum. A resolution carries the original severity, so it follows the same rule as
// the alert it closes. Webhooks saved before the setting existed send everything.
export function meetsMinimum(webhook, event) {
  const rank = (s, fallback) => (SEVERITIES.includes(s) ? SEVERITIES.indexOf(s) : fallback);
  return rank(event?.severity, SEVERITIES.length - 1) >= rank(webhook?.minSeverity, 0);
}

// ntfy publishes JSON to the server root with the topic in the body, so a topic URL
// (https://ntfy.sh/my-topic or https://host/sub/topic) splits into the URL to POST and the topic.
export function ntfyTarget(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic) throw Object.assign(new Error('an ntfy webhook URL must end with the topic, for example https://ntfy.sh/my-topic'), { expose: true });
  u.pathname = `/${parts.map((p) => `${p}/`).join('')}`;
  return { postUrl: u.toString(), topic: decodeURIComponent(topic) };
}
const NTFY_PRIORITY = { critical: 5, warning: 4, info: 3 };

export function formatWebhook(flavor, event, { topic } = {}) {
  const resolved = event.state === 'resolved';
  const line = `[${event.severity}] ${event.title}${resolved ? ' (resolved)' : ''} — ${event.message}`;
  if (flavor === 'ntfy') return { topic, title: `${event.title}${resolved ? ' (resolved)' : ''}`, message: event.message || event.title, priority: resolved ? 3 : (NTFY_PRIORITY[event.severity] || 3), tags: [resolved ? 'white_check_mark' : event.severity === 'critical' ? 'rotating_light' : event.severity === 'warning' ? 'warning' : 'information_source'] };
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: event.state === 'resolved' ? 'resolved' : 'firing', severity: event.severity, title: event.title, message: event.message, serverId: event.serverId, ts: new Date().toISOString() };
}

export function formatDigestWebhook(flavor, digest, { topic } = {}) {
  const alertsLine = digest.alerts.total
    ? `${digest.alerts.total} active${digest.alerts.critical ? ` (${digest.alerts.critical} critical)` : ''}`
    : 'none active';
  const confidenceLine = digest.confidence ? `${digest.confidence.score}% (${digest.confidence.label})` : 'unavailable';
  const updatesLine = digest.outdatedServers ? `${digest.outdatedServers} server${digest.outdatedServers === 1 ? '' : 's'} outdated` : 'all up to date';
  const summary = `${digest.servers} servers, ${digest.instances} instances (${digest.running} running)`;
  const detail = `Alerts: ${alertsLine}\nConfidence: ${confidenceLine}\nUpdates: ${updatesLine}`;
  const line = `Fleet health digest — ${summary}\n${detail}`;
  if (flavor === 'ntfy') return { topic, title: 'Fleet health digest', message: `${summary}\n${detail}`, priority: 2, tags: ['bar_chart'] };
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

// ntfy posts to the server root; every other format posts to the URL as given.
const destination = (url, flavor) => (flavor === 'ntfy' ? ntfyTarget(url) : { postUrl: url, topic: undefined });

export async function postWebhook({ url, flavor, authHeader, authValue }, event) {
  const { postUrl, topic } = destination(url, flavor);
  return sendJson(postUrl, authHeader, authValue, JSON.stringify(formatWebhook(flavor, event, { topic })));
}

export async function postDigestWebhook({ url, flavor, authHeader, authValue }, digest) {
  const { postUrl, topic } = destination(url, flavor);
  return sendJson(postUrl, authHeader, authValue, JSON.stringify(formatDigestWebhook(flavor, digest, { topic })));
}
