import { nextDue, dueSchedules } from './backupSchedule.js';

// Single in-process scheduler. Runs due backups serialized (one at a time),
// records each outcome, and advances nextDueAt — even on failure, so one bad
// run doesn't wedge the schedule. Missed runs (pod was down) fire once on the
// next tick.
//
// notifyFailure is called for a failed run (or failed remote copy), a run that
// ends in needs-review, and once per streak when a schedule has kept deferring
// for deferralAlertMs — a deferral retries every 15 minutes, so a blocker that
// never clears (11-04: a whole day) would otherwise never be reported.
export const DEFAULT_DEFERRAL_ALERT_MS = 2 * 60 * 60000;
export function createBackupScheduler({ store, runBackup, notifyFailure, beforeTick, clock = () => Date.now(), intervalMs = 60000, paused = false, deferralAlertMs = DEFAULT_DEFERRAL_ALERT_MS }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (paused || ticking) return; // never overlap ticks
    ticking = true;
    try {
      if (beforeTick) await beforeTick().catch(() => {});
      const due = dueSchedules(await store.listSchedules(), clock());
      for (const { sourceId, instance, schedule } of due) {
        // A queued schedule may have been paused or repaired while another export ran.
        const latest=(await store.listSchedules())[`${sourceId} ${instance}`];
        if(JSON.stringify(latest)!==JSON.stringify(schedule))continue;
        const startedAt = new Date(clock()).toISOString();
        const run=await store.recordRun({sourceId,instance,startedAt,origin:'schedule',status:'queued',bytes:0,name:'',error:'',destination:{mode:schedule.destinationMode||(schedule.targetId?'target':'local'),targetId:schedule.targetId||null}});
        let localLocation; let remoteDestination;
        let status = 'success'; let bytes = 0; let name = ''; let error = ''; let remoteStatus = ''; let remoteError = ''; let safeReason = null;
        try {
          const r = await runBackup({ sourceId, instance, schedule, runId:run.id, onStart:()=>store.updateRun(run.id,{status:'running'}) });
          localLocation = r?.localLocation; remoteDestination = r?.remoteDestination;
          name = (r && r.name) || ''; bytes = (r && r.bytes) || 0;
          if(r?.pairedComponents)await store.updateRun(run.id,{pairedComponents:r.pairedComponents});
          remoteStatus = (r && r.remoteStatus) || ''; remoteError = (r && r.remoteError) || '';
        }
        catch (e) { status = e.backupDeferred ? 'deferred' : e.backupUncertain ? 'needs-review' : 'failed'; error = e.message || String(e); if (e.backupUncertain && e.cause?.message && !e.safeReason) error += `: ${String(e.cause.message).slice(0, 300)}`; safeReason = e.safeReason || null; }
        // A streak of deferrals starts at its first deferred run and ends at any other outcome.
        const deferred = status === 'deferred';
        const deferredSince = deferred ? (schedule.deferredSince || startedAt) : null;
        const deferralStuck = deferred && !schedule.deferralAlerted && clock() - Date.parse(deferredSince) >= deferralAlertMs;
        await store.markRun(sourceId, instance, { nextDueAt: deferred ? clock()+15*60000 : nextDue(schedule, clock()), lastRunAt: startedAt, deferredSince, deferralAlerted: deferred && (!!schedule.deferralAlerted || deferralStuck), expectedSchedule: schedule });
        await store.updateRun(run.id,{ sourceId, instance, startedAt, finishedAt: new Date(clock()).toISOString(), status, safetyReason: safeReason || (['deferred','needs-review'].includes(status)?error:null), bytes, name, error, remoteStatus, remoteError, ...(localLocation ? { localLocation } : {}), ...(remoteDestination ? { remoteDestination } : {}) });
        // Best-effort, same as remote copy/retention elsewhere in this codebase — a
        // broken/unreachable webhook must never break the tick or block other due
        // schedules from running. A failed remote copy is reported too, even though
        // the local backup succeeded and the run itself still counts as a success —
        // the off-site copy not landing is exactly the kind of thing that used to go
        // silently unnoticed.
        if (notifyFailure) {
          let alert = null;
          if (status === 'failed' || remoteStatus === 'failed') alert = { status: 'failed', error: error || remoteError };
          else if (status === 'needs-review') alert = { status: 'needs-review', error };
          else if (deferralStuck) alert = { status: 'deferred', error, since: deferredSince };
          if (alert) await notifyFailure({ sourceId, instance, ...alert }).catch(() => {});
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
