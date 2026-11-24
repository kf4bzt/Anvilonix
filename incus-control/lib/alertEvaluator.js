import { evaluateServer, diffAlerts, staleDriftAlerts, backupSizeAlerts } from './alertRules.js';
import { meetsMinimum } from './alertWebhook.js';

export function createAlertEvaluator({ listServers, gather, alertStore, fetchAnvilonixStatus, getAnvilonixUrl, getAnvilonixStatusToken, gitopsStore, post, push = null, isSuppressed = async () => false, clock = () => Date.now(), intervalMs = 60000 }) {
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
      const evaluatedServerIds = [];
      for (const server of await listServers()) {
        const signals = await gather(server);
        evaluatedServerIds.push(server.id);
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

      // Anvilonix Backups' status: read once for backup-failed and backup-size-limit.
      const backupEnabled = !config.rules || !config.rules.backupFailed || config.rules.backupFailed.enabled !== false;
      const sizeEnabled = !config.rules || !config.rules.backupSizeLimit || config.rules.backupSizeLimit.enabled !== false;
      const anvilonixStatus = (backupEnabled || sizeEnabled) && fetchAnvilonixStatus ? await fetchAnvilonixStatus({ url: getAnvilonixUrl(), token: getAnvilonixStatusToken() }) : null;
      // A Backups source maps to a Control server by endpoint and certificate; else its own id.
      const serverForSource = async () => {
        const sourceById = new Map((anvilonixStatus?.sources || []).map((s) => [s.id, s]));
        const byPin = new Map((await listServers()).map((s) => [`${s.apiUrl} ${s.fingerprint}`, s]));
        return (sourceId) => { const s = sourceById.get(sourceId), server = s ? byPin.get(`${s.apiUrl} ${s.fingerprint}`) : null; return server ? server.id : sourceId; };
      };
      if (sizeEnabled && anvilonixStatus) allFiring = allFiring.concat(backupSizeAlerts(anvilonixStatus.sizeTrends, config, await serverForSource()));
      // Backups unreachable this minute: its size alerts are not resolved by that.
      else if (sizeEnabled) allFiring = allFiring.concat(Object.values(active || {}).filter((a) => a.rule === 'backup-size-limit'));

      const { toFire, toResolve, nextActive } = diffAlerts(active, allFiring, nowIso);

      // backup-failed: event-based, history only. Anvilonix Backups' status API (Phase 6)
      // reports only the latest run per source/instance, not a full history feed with
      // stable per-run ids the way incus-control's own retired backup store did — so the
      // cursor here is keyed by (sourceId, instance) -> that resource's failed run's own
      // finishedAt/startedAt, not a run id. This fires once per *distinct* failed lastRun
      // seen; if two scheduled runs fail back-to-back before any success in between, only
      // the second is caught (a deliberate, accepted approximation — the resource stays
      // visibly failed in the Backup Server panel and Prometheus gauges regardless).
      const backupEvents = [];
      const backupRunCursor = { ...(evaluatorState.backupRunCursor || {}) };
      if (backupEnabled && fetchAnvilonixStatus) {
        const status = anvilonixStatus;
        if (status) {
          const sourceById = new Map((status.sources || []).map((s) => [s.id, s]));
          const servers = await listServers();
          const serverByApiFingerprint = new Map(servers.map((s) => [`${s.apiUrl} ${s.fingerprint}`, s]));
          for (const r of status.resources || []) {
            // A failed local backup and a failed off-site copy are both real
            // failures worth alerting on — the run can be recorded 'success'
            // overall (the local copy did land) while remoteStatus is 'failed',
            // and that must not go silently unreported the way it used to.
            const localFailed = r.lastRun && r.lastRun.status === 'failed';
            const remoteFailed = r.lastRun && r.lastRun.remoteStatus === 'failed';
            if (!localFailed && !remoteFailed) continue;
            const cursorKey = `${r.sourceId} ${r.instance}`;
            const runKey = r.lastRun.finishedAt || r.lastRun.startedAt || '';
            if (backupRunCursor[cursorKey] === runKey) continue; // already reported this exact failed run
            backupRunCursor[cursorKey] = runKey;
            const source = sourceById.get(r.sourceId);
            const server = source ? serverByApiFingerprint.get(`${source.apiUrl} ${source.fingerprint}`) : null;
            const resolvedServerId = server ? server.id : r.sourceId; // falls back to the raw Anvilonix source id, same as the alertsByRule "deleted server" fallback elsewhere
            const title = localFailed ? `Backup failed: ${r.instance}` : `Off-site backup copy failed: ${r.instance}`;
            const message = (localFailed ? r.lastRun.error : r.lastRun.remoteError) || 'backup run failed';
            backupEvents.push({ key: `${resolvedServerId}:backup-failed:${runKey}`, rule: 'backup-failed', serverId: resolvedServerId, subject: r.instance, severity: 'critical', title, message, state: 'resolved', firstSeen: r.lastRun.startedAt || nowIso, resolvedAt: nowIso });
          }
        }
      }

      const toWebhook = !!(config.webhook && post);
      if (toWebhook || push) {
        // Nothing is sent for an alert covered by a maintenance window. The webhook also skips
        // alerts below its minimum severity; each push device applies its own minimum.
        const send = async (a, state) => {
          const webhookWants = toWebhook && meetsMinimum(config.webhook, a);
          if ((!webhookWants && !push) || await isSuppressed(a).catch(() => false)) return;
          if (webhookWants) await post(config.webhook, { ...a, state }).catch(() => {});
          if (push) await push({ ...a, state }).catch(() => {});
        };
        for (const a of toFire) await send(a, 'firing');
        for (const a of toResolve) await send(a, 'resolved');
        for (const a of backupEvents) await send(a, 'firing');
      }

      const historyAppend = [...toFire.map((a) => ({ ...a })), ...toResolve, ...backupEvents];
      await alertStore.persistEvaluation({ active: nextActive, historyAppend, evaluatorState: { seenRunning, backupRunCursor }, evaluation: { startedAt: nowIso, completedAt: new Date(clock()).toISOString(), serverIds: evaluatedServerIds } });
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
