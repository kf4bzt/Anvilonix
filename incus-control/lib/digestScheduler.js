import { summarizeServer, buildFleetTotals } from './overview.js';
import { matchSourceForServer } from './anvilonixStatus.js';

// Checked on a short fixed cadence (not slept for a full day) so an admin raising or
// lowering intervalHours takes effect without a server restart — tick() itself decides
// whether a digest is actually due based on digestState.lastRunAt.
const DEFAULT_CHECK_INTERVAL_MS = 15 * 60 * 1000;

export function createDigestScheduler({ getServerStore, clientFactory, getUpdatesStore, getAlertStore, post, clock = () => Date.now(), intervalMs = DEFAULT_CHECK_INTERVAL_MS, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken }) {
  let timer = null;
  let ticking = false;

  async function send() {
    const config = await getAlertStore().getConfig();
    if (!config.webhook) { const e = new Error('no webhook configured'); e.expose = true; e.statusCode = 400; throw e; }
    const nowIso = new Date(clock()).toISOString();
    let ok = false;
    let error = null;
    try {
      const servers = await getServerStore().list();
      const updatesSnap = await getUpdatesStore().snapshot();
      const anvilonixStatus = fetchAnvilonixStatus ? await fetchAnvilonixStatus({ url: getAnvilonixUrl?.(), token: getAnvilonixStatusToken?.() }) : null;
      const summaries = await Promise.all(servers.map(async (s) => {
        try {
          const client = await clientFactory(s);
          const guestUpdatesByInstance = updatesSnap.guestUpdates[s.id] || {};
          const anvilonixSource = matchSourceForServer(anvilonixStatus?.sources, s);
          return { id: s.id, name: s.name, ...(await summarizeServer(client, s.name, guestUpdatesByInstance, { anvilonixStatus, anvilonixSource })) };
        } catch { return { id: s.id, name: s.name, reachable: false }; }
      }));
      const { active } = await getAlertStore().snapshot();
      const totals = buildFleetTotals(summaries, { updatesSnap, alertsActive: active });
      const digest = { generatedAt: nowIso, servers: totals.servers, instances: totals.instances, running: totals.running, alerts: totals.alerts, confidence: totals.confidence, outdatedServers: totals.outdatedServers };
      await post(config.webhook, digest);
      ok = true;
    } catch (e) {
      error = e.message;
    }
    await getAlertStore().recordDigestRun({ at: nowIso, ok, error });
    if (!ok) { const e = new Error(error || 'digest send failed'); e.expose = true; throw e; }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const config = await getAlertStore().getConfig();
      if (!config.digest?.enabled || !config.webhook) return;
      const state = await getAlertStore().getDigestState();
      const dueIntervalMs = (config.digest.intervalHours || 24) * 3600000;
      const dueAt = state.lastRunAt ? new Date(state.lastRunAt).getTime() + dueIntervalMs : 0;
      if (clock() < dueAt) return;
      await send().catch(() => {});
    } finally { ticking = false; }
  }

  return {
    tick,
    sendNow: () => send(),
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
