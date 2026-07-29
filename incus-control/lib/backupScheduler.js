import { nextDue, dueSchedules } from './backupSchedule.js';

// Single in-process scheduler. Runs due backups serialized (one at a time), records
// each outcome, and advances nextDueAt — even on failure, so one bad run doesn't wedge
// the schedule. Missed runs (pod was down) fire once on the next tick.
export function createBackupScheduler({ store, runBackup, clock = () => Date.now(), intervalMs = 60000 }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (ticking) return; // never overlap ticks
    ticking = true;
    try {
      const due = dueSchedules(await store.listSchedules(), clock());
      for (const { serverId, instance, schedule } of due) {
        const startedAt = new Date(clock()).toISOString();
        let status = 'success'; let bytes = 0; let name = ''; let error = '';
        try { const r = await runBackup({ serverId, instance, schedule }); name = (r && r.name) || ''; bytes = (r && r.bytes) || 0; }
        catch (e) { status = 'failed'; error = e.message || String(e); }
        await store.markRun(serverId, instance, { nextDueAt: nextDue(schedule, clock()), lastRunAt: startedAt });
        await store.recordRun({ serverId, instance, startedAt, finishedAt: new Date(clock()).toISOString(), status, bytes, name, error, targetId: schedule.targetId || null });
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
