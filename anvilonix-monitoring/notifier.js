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
