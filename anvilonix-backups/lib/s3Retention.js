import { toPrune } from './backupRetention.js';

// Retention for S3-only schedules, applied after a scheduled archive verifies.
// Only this schedule's own completed instance archives on the same destination
// are candidates: manual archives, paired-backup components, archives a recovery
// is using, and the newest archive are always kept. Each prune removes the
// completion manifest first (so discovery can't bring the archive back), then
// the archive, then its catalog row; a row left "deleting" by an interruption
// is finished on the next run and is never offered as a recovery point.
export async function pruneS3Retention({ store, storage, sourceId, instance, targetId, targetIdentity, retention, now = Date.now(), log = console.info }) {
  const [archives, runs, restores] = await Promise.all([store.listS3Archives(), store.listRuns(), store.listRestores()]);
  const own = archives.filter(r => !r.resourceKind && r.sourceId === sourceId && r.instance === instance && r.targetId === targetId && r.targetIdentity === targetIdentity);
  const paired = new Set(runs.flatMap(r => (r.pairedComponents || []).map(c => c.archiveId)).filter(Boolean));
  const inUse = new Set(restores.filter(r => ['running', 'queued'].includes(r.status) && r.sourceId === sourceId && r.instance === instance).map(r => r.backupName));
  const completed = own.filter(r => r.status === 'completed');
  const newest = completed.reduce((a, r) => (!a || Date.parse(r.createdAt) > Date.parse(a.createdAt) ? r : a), null);
  const eligible = completed.filter(r => r.scheduled === true && !paired.has(r.id));
  const selected = new Set(toPrune(eligible.map(r => ({ name: r.id, createdAt: r.createdAt })), retention, now));
  const doomed = [
    ...own.filter(r => r.status === 'deleting'),
    ...eligible.filter(r => selected.has(r.id) && r.id !== newest?.id && !inUse.has(r.name)),
  ];
  const removed = [];
  for (const row of doomed) {
    await store.saveS3Archive({ ...row, status: 'deleting' });
    await storage.remove(row.manifestKey);
    await storage.remove(row.key);
    await store.removeS3Archive(row.id);
    removed.push(row.name);
    log(JSON.stringify({ audit: 's3-archive-pruned', sourceId, instance, targetId, name: row.name, bytes: row.bytes ?? null, createdAt: row.createdAt }));
  }
  return removed;
}
