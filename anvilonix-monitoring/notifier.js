import { validateUrl } from './lib.js';

// Outbound alerts for service checks. ntfy publishes JSON to the server root
// with the topic in the body, so a topic URL (https://ntfy.sh/my-topic, or a
// self-hosted https://host/sub/topic) splits into the URL to POST and the topic.
export function ntfyTarget(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const topic = parts.pop();
  if (!topic) throw new Error('NOTIFY_URL for ntfy must end with the topic, e.g. https://ntfy.sh/my-topic');
  u.pathname = `/${parts.map((p) => `${p}/`).join('')}`;
  return { postUrl: u.toString(), topic: decodeURIComponent(topic) };
}

export function formatAlert(flavor, alert, { topic } = {}) {
  const down = alert.event === 'down';
  const message = down
    ? `${alert.name} is down since ${alert.since}: ${alert.error} (${alert.url})`
    : `${alert.name} recovered at ${alert.at}${alert.since ? `; down since ${alert.since}` : ''} (${alert.url})`;
  if (flavor === 'ntfy') return { topic, title: `Anvilonix Monitoring: ${alert.name} ${down ? 'down' : 'recovered'}`, message, priority: down ? 4 : 3, tags: [down ? 'rotating_light' : 'white_check_mark'] };
  return { event: alert.event, service: alert.name, url: alert.url, error: alert.error || null, since: alert.since || null, ts: alert.at };
}

export function createNotifier(env, fetcher = fetch) {
  if (!env.NOTIFY_URL) return null;
  validateUrl(env.NOTIFY_URL.replace(/\/?$/, '/'));
  const flavor = env.NOTIFY_FLAVOR || 'ntfy';
  if (!['ntfy', 'generic'].includes(flavor)) throw new Error('NOTIFY_FLAVOR must be ntfy or generic');
  const target = flavor === 'ntfy' ? ntfyTarget(env.NOTIFY_URL) : { postUrl: env.NOTIFY_URL, topic: null };
  const token = env.NOTIFY_TOKEN || '';
  return async (alert) => {
    const res = await fetcher(target.postUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(formatAlert(flavor, alert, { topic: target.topic })),
    });
    await res.text().catch(() => {});
    if (!res.ok) throw new Error(`Notification returned HTTP ${res.status}`);
  };
}

// Without NOTIFY_URL, service alerts go to Incus Control, which delivers them through the
// alert webhook set in the Dashboard (Monitoring → Alert rules → Notifications). Control
// answers {delivered:false} when no webhook is set or the alert is below its minimum.
export function createControlNotifier(panelUrl, token, fetcher = fetch) {
  const url = new URL('/api/integrations/monitoring/v1/service-alerts', panelUrl);
  return async (alert) => {
    const res = await fetcher(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ event: alert.event, name: alert.name, url: alert.url || '', error: alert.error || '', since: alert.since || '', at: alert.at }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error('Incus Control does not accept service alerts yet; update it');
    if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error.slice(0, 200) : `Incus Control returned HTTP ${res.status}`);
    return body;
  };
}

// Resource alerts (sustained usage, capacity forecasts) also go through Control.
export function createControlResourceNotifier(panelUrl, token, fetcher = fetch) {
  const url = new URL('/api/integrations/monitoring/v1/resource-alerts', panelUrl);
  return async (event) => {
    const res = await fetcher(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ key: event.key, rule: event.rule, subject: event.subject, ...(event.ref?.serverId ? { serverId: event.ref.serverId } : {}), severity: event.severity, state: event.state, title: event.title.slice(0, 200), message: event.message.slice(0, 1000) }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error('Incus Control does not accept resource alerts yet; update it');
    if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error.slice(0, 200) : `Incus Control returned HTTP ${res.status}`);
    return body;
  };
}
