// Monitoring → Push notifications: alerts on this phone or computer, even with the Dashboard
// closed. The browser subscribes at its push service with Incus Control's public key; Control
// keeps the device and sends it each alert at or above the chosen severity.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const SEVERITY = {critical: 'Critical only', warning: 'Warnings and critical', info: 'Everything'};
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : 'Never');

export function deviceName(ua = '') {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Mac OS X|Macintosh/.test(ua)) return 'Mac';
  if (/Linux|CrOS/.test(ua)) return 'Linux PC';
  return 'This device';
}
const toBytes = (b64u) => { const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64u.length % 4)) % 4)); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
const sameKey = (a, b) => { if (!a) return false; const x = new Uint8Array(a); return x.length === b.length && x.every((v, i) => v === b[i]); };

// Why this browser can't receive push here, or null.
export function unsupportedReason(env) {
  if (!env.isSecureContext) return 'The Dashboard must be opened over HTTPS to receive push notifications.';
  const ios = /iPhone|iPad/.test(env.userAgent || '');
  if (!env.navigator?.serviceWorker || !env.PushManager || !env.Notification) return ios ? 'On iPhone and iPad, add the Dashboard to the Home Screen (Share → Add to Home Screen) and open it from there, then turn notifications on.' : 'This browser cannot receive push notifications.';
  return null;
}

export function createPushUI({api, panel, notify, rerender, env = globalThis, now = () => Date.now()}) {
  let data = null, error = null, loadedAt = 0, thisHash = null, busy = null;
  const nav = env.navigator;
  async function registration() {
    const reg = await nav.serviceWorker.getRegistration('/workspace/');
    if (reg) return reg;
    return Promise.race([nav.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('The Dashboard\'s service worker is not running. Reload the page and try again.')), 10000))]);
  }
  async function currentSubscription() {
    const reg = await nav.serviceWorker.getRegistration('/workspace/');
    return reg ? reg.pushManager.getSubscription() : null;
  }
  async function hash(endpoint) {
    const digest = await env.crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  }
  async function load(force = false) {
    if (!force && loadedAt && now() - loadedAt < 60000) return false;
    loadedAt = now();
    try {
      data = await api('/api/workspace/push'); error = null;
      if (!unsupportedReason(env)) { const sub = await currentSubscription().catch(() => null); thisHash = sub ? await hash(sub.endpoint) : null; }
    } catch (e) { error = e.message; }
    return true;
  }
  const mine = () => (thisHash ? (data?.devices || []).find((d) => d.endpointHash === thisHash) : null) || null;
  const severitySelect = (value) => `<label>Notify me about<select name="minSeverity">${Object.entries(SEVERITY).map(([k, v]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`;

  function render() {
    void load().then((fetched) => { if (fetched) rerender(); });
    const intro = 'Alerts on this phone or computer, even when the Dashboard is closed. They are sent as well as your Notifications destination, each device with its own minimum severity.';
    if (error) return panel('Push notifications', intro, `<div class="callout">${esc(error)}</div>`);
    if (!data) return panel('Push notifications', intro, '<p class="muted">Reading…</p>');
    const reason = unsupportedReason(env), me = reason ? null : mine();
    let here;
    if (reason) here = `<div class="callout" data-push-unsupported>${esc(reason)}</div>`;
    else if (env.Notification.permission === 'denied') here = '<div class="callout" data-push-blocked>Notifications are blocked for this site. Allow them in the browser\'s site settings (the icon left of the address), then reload.</div>';
    else if (me) here = `<p><span class="pill good">On</span> for this device: <strong>${esc(me.label)}</strong></p><form class="maintenance-form" data-push-form><label>Device name<input name="label" maxlength="60" required value="${esc(me.label)}"></label>${severitySelect(me.minSeverity)}<div class="workflow-actions"><button class="secondary" type="submit" ${busy ? 'disabled' : ''}>Save</button><button class="secondary" type="button" data-push-test="${esc(me.id)}" ${busy ? 'disabled' : ''}>${busy === 'test' ? 'Sending…' : 'Send test'}</button><button class="secondary" type="button" data-push-off="${esc(me.id)}" ${busy ? 'disabled' : ''}>Turn off</button></div></form>`;
    else here = `<form class="maintenance-form" data-push-form><label>Device name<input name="label" maxlength="60" required value="${esc(deviceName(env.navigator?.userAgent || env.userAgent))}"></label>${severitySelect('warning')}<div class="workflow-actions"><button class="primary" type="submit" ${busy ? 'disabled' : ''}>${busy === 'on' ? 'Turning on…' : 'Turn on for this device'}</button></div></form>`;
    const others = (data.devices || []).filter((d) => d !== me);
    const list = others.length ? `<h3>Your other devices</h3><div class="table-wrap"><table><thead><tr><th>DEVICE</th><th>SENDS</th><th>LAST SENT</th><th></th></tr></thead><tbody>${others.map((d) => `<tr><td><strong>${esc(d.label)}</strong><small>Since ${esc(when(d.createdAt))}</small></td><td>${esc(SEVERITY[d.minSeverity] || d.minSeverity)}</td><td>${esc(when(d.lastSentAt))}${d.lastError ? `<small>Last problem: ${esc(d.lastError.message)}</small>` : ''}</td><td><button class="secondary" data-push-remove="${esc(d.id)}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '';
    return panel('Push notifications', intro, here + list);
  }

  async function turnOn(label, minSeverity) {
    const permission = await env.Notification.requestPermission();
    if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser\'s site settings, then try again.' : 'Notifications were not allowed.');
    const reg = await registration(), key = toBytes(data.publicKey);
    let sub = await reg.pushManager.getSubscription();
    // A subscription made for another key (Control's key changed) can't be reused.
    if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: key});
    const json = sub.toJSON();
    await api('/api/workspace/push/devices', {method: 'POST', body: JSON.stringify({endpoint: json.endpoint, keys: json.keys, label, minSeverity})});
  }
  function bind(root = document) {
    const act = async (kind, work) => {
      busy = kind; rerender();
      try { await work(); } catch (e) { notify(e.message, 'error'); }
      busy = null; await load(true); rerender();
    };
    const f = root.querySelector('[data-push-form]');
    if (f) f.onsubmit = (e) => {
      e.preventDefault();
      const label = f.elements.label.value.trim(), minSeverity = f.elements.minSeverity.value;
      if (mine()) return act('save', async () => { const sub = await currentSubscription(); const json = sub.toJSON(); await api('/api/workspace/push/devices', {method: 'POST', body: JSON.stringify({endpoint: json.endpoint, keys: json.keys, label, minSeverity})}); notify('Saved.'); });
      return act('on', async () => { await turnOn(label, minSeverity); notify(`Push notifications on for ${label}. Use Send test to check.`); });
    };
    root.querySelector('[data-push-test]')?.addEventListener('click', (e) => act('test', async () => { await api(`/api/workspace/push/devices/${e.currentTarget.dataset.pushTest}/test`, {method: 'POST', body: '{}'}); notify('Test sent. It should appear in a few seconds.'); }));
    root.querySelector('[data-push-off]')?.addEventListener('click', (e) => { const id = e.currentTarget.dataset.pushOff; act('off', async () => { await api(`/api/workspace/push/devices/${id}`, {method: 'DELETE'}); const sub = await currentSubscription().catch(() => null); await sub?.unsubscribe().catch(() => {}); notify('Push notifications off for this device.'); }); });
    root.querySelectorAll('[data-push-remove]').forEach((b) => b.addEventListener('click', () => act('remove', async () => { await api(`/api/workspace/push/devices/${b.dataset.pushRemove}`, {method: 'DELETE'}); notify('Device removed.'); })));
  }
  const leave = () => { loadedAt = 0; };
  return {render, bind, leave};
}
