import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

// Near-verbatim port of incus-control's lib/alertWebhook.js, adapted to
// backup-run events instead of alert events — proven shape, not redesigned.
const LABEL = { failed: 'FAILED', 'needs-review': 'NEEDS REVIEW', deferred: 'STUCK', success: 'OK' };
// ntfy priorities: 4 = high (phone buzzes), 3 = default, 2 = low.
const NTFY = { failed: [4, 'rotating_light'], deferred: [4, 'hourglass'], 'needs-review': [3, 'warning'], success: [2, 'white_check_mark'] };

function describe(event) {
  const kind = event.kind || 'backup'; // snapshot runs (Phase 11) pass kind: 'snapshot' so a message can tell the two apart
  const what = `${kind} for ${event.instance} on ${event.sourceName}`;
  if (event.status === 'success') return { kind, text: `${what} — ${event.name}` };
  if (event.status === 'deferred') return { kind, text: `${what} has been deferred since ${event.since} — ${event.error}` };
  return { kind, text: `${what} — ${event.error}` };
}

// ntfy publishes JSON to the server root with the topic in the body, so a
// topic URL (https://ntfy.sh/my-topic, or a self-hosted https://host/sub/topic)
// splits into the URL to POST to and the topic.
export function ntfyTarget(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic) throw Object.assign(new Error('an ntfy URL must end with the topic, e.g. https://ntfy.sh/my-topic'), { expose: true });
  u.pathname = `/${parts.map((p) => `${p}/`).join('')}`;
  u.search = '';
  return { postUrl: u.toString(), topic: decodeURIComponent(topic) };
}

export function formatWebhook(flavor, event, { topic } = {}) {
  const label = LABEL[event.status] || String(event.status).toUpperCase();
  const { kind, text } = describe(event);
  const line = `[${label}] ${text}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  if (flavor === 'ntfy') {
    const [priority, tag] = NTFY[event.status] || [3, 'warning'];
    return { topic, title: `Anvilonix ${kind} ${label.toLowerCase()}: ${event.instance}`, message: text, priority, tags: [tag] };
  }
  return { event: event.status, kind, sourceId: event.sourceId, sourceName: event.sourceName, instance: event.instance, name: event.name, error: event.error, ...(event.since ? { since: event.since } : {}), ts: new Date().toISOString() };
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
  if (flavor === 'ntfy') {
    const { postUrl, topic } = ntfyTarget(url);
    return sendJson(postUrl, authHeader, authValue, JSON.stringify(formatWebhook(flavor, event, { topic })));
  }
  return sendJson(url, authHeader, authValue, JSON.stringify(formatWebhook(flavor, event)));
}
