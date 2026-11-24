// What happened in Backups, newest first, for the Dashboard's activity log: backup runs
// (who started them, how they ended), cancels and interruption reviews, schedule changes,
// export lock releases and recovery imports. Reasons shown are the engine's own wording
// (safetyReason) or what an operator typed; raw remote errors are never included.
const text = (v, max = 300) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const subjectOf = (r) => (r.resource?.database ? `${r.instance}/${r.resource.database}` : r.resource?.name ? `${r.resource.pool}/${r.resource.name}` : r.instance);
const KIND = { 'custom-volume': 'Volume backup', 'postgresql-database': 'Database export' };
const OUTCOME = { success: 'success', failed: 'failure', 'needs-review': 'warning', deferred: 'warning', cancelled: 'info', running: 'info', queued: 'info' };
const VERB = { success: 'completed', failed: 'failed', 'needs-review': 'needs review', deferred: 'deferred', cancelled: 'cancelled', running: 'running', queued: 'queued' };

export function backupActivity({ runs = [], scheduleAudit = [], releases = [], restores = [], limit = 300 }) {
  const out = [];
  for (const r of runs) {
    // Who started it: a person (Dashboard or Backups), the schedule, or Incus Control (its
    // Back up button or Jarvis). Runs recorded before origins were kept say unknown.
    const what = KIND[r.resourceKind] || 'Backup', actor = r.username || { schedule: 'schedule', control: 'Incus Control' }[r.origin] || 'unknown';
    // A cancelled run is shown once, as the cancel (who and why).
    if (r.status !== 'cancelled') out.push({ at: r.finishedAt || r.startedAt || r.timestamp, actor, action: `${what} ${VERB[r.status] || r.status}`, subject: subjectOf(r), sourceId: r.sourceId, outcome: OUTCOME[r.status] || 'info', detail: text(r.status === 'success' ? null : r.safetyReason) });
    if (r.cancellation) out.push({ at: r.cancellation.at, actor: r.cancellation.username, action: 'Backup run cancelled', subject: subjectOf(r), sourceId: r.sourceId, outcome: 'info', detail: text(r.cancellation.note) });
    if (r.interruptionReview) out.push({ at: r.interruptionReview.at, actor: r.interruptionReview.username, action: 'Interrupted run reviewed', subject: subjectOf(r), sourceId: r.sourceId, outcome: 'info', detail: text(r.interruptionReview.note) });
  }
  for (const a of scheduleAudit) {
    const after = a.result?.schedule, action = a.repairFrom ? 'Backup schedule repaired' : !a.before ? 'Backup schedule added' : after?.enabled === false && a.before.enabled !== false ? 'Backup schedule paused' : 'Backup schedule changed';
    out.push({ at: a.at, actor: a.username, action, subject: a.instance, sourceId: a.sourceId, outcome: 'info', detail: null });
  }
  for (const r of releases) out.push({ at: r.releasedAt, actor: r.username, action: 'Backup queue lock released', subject: r.instance, sourceId: r.sourceId, outcome: 'info', detail: text(r.note) });
  for (const r of restores) {
    out.push({ at: r.finishedAt || r.startedAt, actor: r.username || 'unknown', action: r.drillId ? `Restore drill ${VERB[r.status] || r.status}` : `Recovery ${r.status === 'success' ? 'imported' : VERB[r.status] || r.status}`, subject: r.restoreAs ? `${r.instance} → ${r.restoreAs}` : r.instance, sourceId: r.sourceId, outcome: OUTCOME[r.status] || 'info', detail: r.status === 'success' ? null : text(r.message) });
    for (const v of r.reviews || []) out.push({ at: v.at, actor: v.username, action: 'Recovery job reviewed', subject: r.restoreAs || r.instance, sourceId: r.sourceId, outcome: 'info', detail: text(v.note) });
  }
  return out.filter((e) => e.at && Number.isFinite(Date.parse(e.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}
