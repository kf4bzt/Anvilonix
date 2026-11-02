import { buildBackupSpec, backupName } from './backup.js';
import { remoteDir, remoteKey } from './remoteKey.js';
import { toPrune } from './backupRetention.js';
import { backupCreatedAtFromName } from './backupName.js';

// Create → export → store → clean up the on-source copy. The one implementation
// both the HTTP "Back up now" route and the scheduler call, so they can't drift.
export async function performBackup({ source, instance, client, storageTarget, openBackupStream, portable = false, coverageReview, onPhase = async()=>{} }) {
  const spec = buildBackupSpec({ name: backupName(), optimizedStorage: !portable, ...(coverageReview?{rootOnly:coverageReview.scope==='system',instanceOnly:!coverageReview.includeSnapshots}:{}) });
  await onPhase('export');
  await client.createBackup(instance, spec);
  await onPhase('download');
  const stream = await openBackupStream({ source, instance, backup: spec.name });
  const key = remoteKey(source.id, instance, spec.name);
  await storageTarget.upload(stream, key);
  // The copy on the source itself was only needed to produce the export —
  // Anvilonix's durable copy is the one just written to storageTarget. Best-
  // effort: a failure here must never fail a backup that already succeeded.
  await onPhase('source-cleanup');
  await client.deleteBackup(instance, spec.name).catch(() => {});
  const { size } = await storageTarget.stat(key);
  await onPhase('local-stored');
  return { name: spec.name, bytes: size, localLocation: storageTarget.location?.(key) };
}

// Additional off-site copy (Phase 3): local storage is already the durable,
// canonical copy by the time this runs, so this streams local -> remote
// rather than re-fetching from the Incus source a second time (which by now
// no longer even has a copy — performBackup deleted it). A sibling export,
// not folded into performBackup itself: the local write must never be gated
// on a remote target's availability.
export async function copyToRemote({ sourceId, instance, backupName: name, storageTarget, remoteUploader }) {
  const key = remoteKey(sourceId, instance, name);
  const { size } = await storageTarget.stat(key);
  const stream = await storageTarget.download(key);
  await remoteUploader.upload(stream, key, size);
}

// Retention is a property of the instance, not of how a given run was
// triggered — both the scheduler and a manual "Back up now" call these with
// the instance's schedule's own retention settings, so a manual backup is
// pruned exactly the same as a scheduled one (Phase 10). No-op (returns [])
// when retention is unset/both zero, matching toPrune's own contract.
export async function pruneLocalRetention({ sourceId, instance, storageTarget, retention }) {
  if (!retention || (!retention.keepLast && !retention.keepDays)) return [];
  const prefix = remoteDir(sourceId, instance);
  const keys = await storageTarget.list(prefix);
  const existing = await Promise.all(keys.map(async (k) => ({ name: k.slice(prefix.length).replace(/\.tar\.gz$/, ''), createdAt: (await storageTarget.stat(k)).mtime })));
  const prune = toPrune(existing, retention, Date.now());
  for (const name of prune) await storageTarget.remove(`${prefix}${name}.tar.gz`).catch(() => {});
  return prune;
}

// Mirrors pruneLocalRetention against a remote target — no stat()/mtime on
// remote storage the way local has, so createdAt comes from the backup
// name's own embedded timestamp instead. Best-effort: an unreachable/
// misconfigured remote target prunes nothing rather than throwing.
export async function pruneRemoteRetention({ sourceId, instance, remoteUploader, retention }) {
  if (!retention || (!retention.keepLast && !retention.keepDays)) return [];
  const prefix = remoteDir(sourceId, instance);
  try {
    const remoteKeys = await remoteUploader.list(prefix).catch(() => []);
    const remoteBackups = remoteKeys.map((k) => {
      const remoteName = k.slice(prefix.length).replace(/\.tar\.gz$/, '');
      return { name: remoteName, createdAt: backupCreatedAtFromName(remoteName) || '' };
    });
    const prune = toPrune(remoteBackups, retention, Date.now());
    for (const name of prune) await remoteUploader.remove(remoteKey(sourceId, instance, name)).catch(() => {});
    return prune;
  } catch {
    return [];
  }
}
