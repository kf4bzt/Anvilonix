// Sends an alert to every push device whose minimum severity it meets, alongside the alert
// webhook. A resolution carries the original severity, so it reaches the same devices as
// the alert it closes. Push is best effort: failures are recorded on the device, never thrown.
import { meetsMinimum } from './alertWebhook.js';
import { sendPush } from './webPush.js';

// What the service worker shows. Kept small: push services cap payloads near 4 KB.
export function pushPayload(event) {
  const resolved = event.state === 'resolved';
  return {
    title: `${resolved ? 'Resolved: ' : ''}${String(event.title || 'Anvilonix alert')}`.slice(0, 120),
    body: String(event.message || '').slice(0, 400),
    severity: event.severity, state: resolved ? 'resolved' : 'firing',
    tag: String(event.key || event.title || 'anvilonix').slice(0, 200),
  };
}

export function createPushDelivery({ getStore, fetcher = fetch, clock = () => Date.now() }) {
  // {sent, failed}. only: send to that device id alone (the device's test message).
  async function send(event, { only = null } = {}) {
    const store = getStore();
    const devices = (await store.list()).filter((d) => (only ? d.id === only : meetsMinimum(d, event)));
    if (!devices.length) return { sent: 0, failed: 0 };
    const [vapid, subject] = await Promise.all([store.vapid(), store.subject()]);
    const urgency = event.state !== 'resolved' && ['warning', 'critical'].includes(event.severity) ? 'high' : 'normal';
    const payload = pushPayload(event);
    const results = await Promise.all(devices.map(async (d) => ({ id: d.id, result: await sendPush(d, payload, { vapid, subject, urgency, fetcher, now: clock() }).catch((e) => ({ ok: false, gone: false, error: e.message })) })));
    await store.recordResults(results).catch(() => {});
    const sent = results.filter((r) => r.result.ok).length;
    return { sent, failed: results.length - sent, ...(only ? { error: results[0]?.result.error || null } : {}) };
  }
  return { send };
}
