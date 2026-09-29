import { nextDue, dueSchedules } from './backupSchedule.js';

// Single in-process scheduler. Runs due backups serialized (one at a time),
// records each outcome, and advances nextDueAt — even on failure, so one bad
// run doesn't wedge the schedule. Missed runs (pod was down) fire once on the
// next tick.
export function createBackupScheduler({ store, runBackup, notifyFailure, beforeTick, clock = () => Date.now(), intervalMs = 60000 }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (ticking) return; // never overlap ticks
    ticking = true;
    try {
      if (beforeTick) await beforeTick().catch(() => {});
      const due = dueSchedules(await store.listSchedules(), clock());
      for (const { sourceId, instance, schedule } of due) {
        const startedAt = new Date(clock()).toISOString();
        let localLocation; let remoteDestination;
        let status = 'success'; let bytes = 0; let name = ''; let error = ''; let remoteStatus = ''; let remoteError = '';
        try {
          const r = await runBackup({ sourceId, instance, schedule });
          localLocation = r?.localLocation; remoteDestination = r?.remoteDestination;
          name = (r && r.name) || ''; bytes = (r && r.bytes) || 0;
          remoteStatus = (r && r.remoteStatus) || ''; remoteError = (r && r.remoteError) || '';
        }
        catch (e) { status = 'failed'; error = e.message || String(e); }
        await store.markRun(sourceId, instance, { nextDueAt: nextDue(schedule, clock()), lastRunAt: startedAt });
        await store.recordRun({ sourceId, instance, startedAt, finishedAt: new Date(clock()).toISOString(), status, bytes, name, error, remoteStatus, remoteError, ...(localLocation ? { localLocation } : {}), ...(remoteDestination ? { remoteDestination } : {}) });
        // Best-effort, same as remote copy/retention elsewhere in this codebase — a
        // broken/unreachable webhook must never break the tick or block other due
        // schedules from running. A failed remote copy is reported too, even though
        // the local backup succeeded and the run itself still counts as a success —
        // the off-site copy not landing is exactly the kind of thing that used to go
        // silently unnoticed.
        if ((status === 'failed' || remoteStatus === 'failed') && notifyFailure) {
          await notifyFailure({ sourceId, instance, error: error || remoteError }).catch(() => {});
        }
      }
    } finally { ticking = false; }
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
      if (timer.unref) timer.unref(); // don't keep the process alive
      tick().catch(() => {}); // immediate catch-up
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
