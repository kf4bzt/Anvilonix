import { evaluateServer, diffAlerts, staleDriftAlerts } from './alertRules.js';

export function createAlertEvaluator({ listServers, gather, alertStore, backupStore, gitopsStore, post, clock = () => Date.now(), intervalMs = 60000 }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const { config, active, evaluatorState } = await alertStore.getEvaluatorInputs();
      const nowIso = new Date(clock()).toISOString();
      let seenRunning = evaluatorState.seenRunning || [];
      let allFiring = [];
      for (const server of await listServers()) {
        const signals = await gather(server);
        const r = evaluateServer(signals, config, seenRunning);
        seenRunning = r.seenRunning;
        allFiring = allFiring.concat(r.firing);
      }
      // GitOps drift pending too long — a durable gitopsStore record, not a live per-server
      // signal, so it's computed separately from evaluateServer() above and just concatenated
      // in before diffAlerts() runs, so it gets the identical fire-once/auto-resolve/dedup
      // lifecycle every pressure alert already gets, through the same webhook/history below.
      const gitopsRule = config.rules && config.rules.gitopsStaleDrift;
      const gitopsEnabled = !gitopsRule || gitopsRule.enabled !== false;
      if (gitopsEnabled && gitopsStore) {
        const drift = await gitopsStore.listDrift();
        allFiring = allFiring.concat(staleDriftAlerts(drift, config, clock()));
      }

      const { toFire, toResolve, nextActive } = diffAlerts(active, allFiring, nowIso);

      // backup-failed: event-based, history only, tracked by cursor
      const backupEvents = [];
      let lastRunCursor = evaluatorState.lastRunCursor || null;
      const backupEnabled = !config.rules || !config.rules.backupFailed || config.rules.backupFailed.enabled !== false;
      if (backupEnabled && backupStore) {
        const runs = await backupStore.listRuns({ limit: 100 });
        const idx = lastRunCursor ? runs.findIndex((r) => r.id === lastRunCursor) : runs.length;
        const fresh = idx === -1 ? runs : runs.slice(0, idx);
        for (const run of fresh.filter((r) => r.status === 'failed')) {
          backupEvents.push({ key: `${run.serverId}:backup-failed:${run.id}`, rule: 'backup-failed', serverId: run.serverId, subject: run.instance, severity: 'critical', title: `Backup failed: ${run.instance}`, message: run.error || 'backup run failed', state: 'resolved', firstSeen: run.startedAt || nowIso, resolvedAt: nowIso });
        }
        if (runs[0]) lastRunCursor = runs[0].id;
      }

      if (config.webhook && post) {
        for (const a of toFire) await post(config.webhook, { ...a, state: 'firing' }).catch(() => {});
        for (const a of toResolve) await post(config.webhook, { ...a, state: 'resolved' }).catch(() => {});
        for (const a of backupEvents) await post(config.webhook, { ...a, state: 'firing' }).catch(() => {});
      }

      const historyAppend = [...toFire.map((a) => ({ ...a })), ...toResolve, ...backupEvents];
      await alertStore.persistEvaluation({ active: nextActive, historyAppend, evaluatorState: { seenRunning, lastRunCursor } });
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
