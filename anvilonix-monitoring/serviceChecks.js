import { validateUrl } from './lib.js';

// HTTP health checks for services Monitoring doesn't otherwise see, such as an
// S3 endpoint that backups depend on. A service is "down" only after
// failThreshold failed checks in a row, so a single blip doesn't page anyone;
// one alert goes out when it goes down and one when it recovers.

const MAX_BODY = 64 * 1024;

export function parseServiceChecks(raw) {
  if (!raw) return [];
  const checks = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(checks) || checks.length > 50) throw new Error('Service checks must be an array of at most 50 entries');
  const names = new Set();
  return checks.map((c) => {
    if (!c || typeof c.name !== 'string' || !c.name.trim() || c.name.length > 80) throw new Error('Each service check needs a name (at most 80 characters)');
    if (names.has(c.name)) throw new Error(`Duplicate service check name: ${c.name}`);
    names.add(c.name);
    const url = validateUrl(c.url);
    if (c.expectJson !== undefined && (typeof c.expectJson !== 'object' || c.expectJson === null || Array.isArray(c.expectJson))) throw new Error(`${c.name}: expectJson must be an object of fields the response must contain`);
    const timeoutSeconds = c.timeoutSeconds ?? 10;
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 60) throw new Error(`${c.name}: timeoutSeconds must be between 1 and 60`);
    return { name: c.name, url: url.toString(), expectJson: c.expectJson || null, timeoutSeconds };
  });
}

export async function checkService(check, { fetcher = fetch, now = () => Date.now() } = {}) {
  const started = now();
  try {
    const res = await fetcher(check.url, { redirect: 'manual', signal: AbortSignal.timeout(check.timeoutSeconds * 1000) });
    const text = (await res.text()).slice(0, MAX_BODY);
    if (res.status < 200 || res.status > 299) return { ok: false, status: res.status, latencyMs: now() - started, error: `HTTP ${res.status}` };
    if (check.expectJson) {
      let body;
      try { body = JSON.parse(text); } catch { return { ok: false, status: res.status, latencyMs: now() - started, error: 'Response is not JSON' }; }
      for (const [key, want] of Object.entries(check.expectJson)) {
        if (body?.[key] !== want) return { ok: false, status: res.status, latencyMs: now() - started, error: `Expected ${key}=${JSON.stringify(want)}, got ${JSON.stringify(body?.[key] ?? null)}` };
      }
    }
    return { ok: true, status: res.status, latencyMs: now() - started, error: null };
  } catch (e) {
    const code = e.cause?.code || e.code || e.cause?.message;
    const error = e.name === 'TimeoutError' ? `Timed out after ${check.timeoutSeconds}s` : code ? `Connection failed (${String(code).slice(0, 120)})` : 'Connection failed';
    return { ok: false, status: null, latencyMs: now() - started, error };
  }
}

export function createServiceMonitor({ checks, notify = async () => {}, failThreshold = 2, fetcher, clock = () => Date.now(), log = console.warn }) {
  const send = (alert) => notify(alert).catch((e) => log(JSON.stringify({ warning: 'service-alert-failed', service: alert.name, event: alert.event, error: e.message })));
  const state = new Map(checks.map((c) => [c.name, { name: c.name, url: c.url, state: 'pending', failures: 0, downSince: null, checkedAt: null, status: null, latencyMs: null, error: null }]));

  async function tick() {
    await Promise.all(checks.map(async (check) => {
      const result = await checkService(check, { fetcher, now: clock });
      const s = state.get(check.name);
      const at = new Date(clock()).toISOString();
      Object.assign(s, { checkedAt: at, status: result.status, latencyMs: result.latencyMs, error: result.error });
      if (result.ok) {
        const wasDown = s.state === 'down';
        s.failures = 0; s.state = 'up';
        if (wasDown) {
          const since = s.downSince; s.downSince = null;
          await send({ event: 'recovered', name: s.name, url: s.url, since, at });
        }
        return;
      }
      s.failures += 1;
      if (s.failures === 1) s.firstFailureAt = at;
      if (s.state !== 'down' && s.failures >= failThreshold) {
        s.state = 'down'; s.downSince = s.firstFailureAt;
        await send({ event: 'down', name: s.name, url: s.url, error: result.error, since: s.downSince, at });
      } else if (s.state !== 'down') s.state = 'failing';
    }));
  }

  const list = () => [...state.values()].map(({ firstFailureAt, ...s }) => s);
  return { tick, list };
}
