import { buildBackupSpec, backupName } from './backup.js';
import { remoteKey } from './remoteKey.js';

// Create → export → store → clean up the on-source copy. The one implementation
// both the HTTP "Back up now" route and the scheduler call, so they can't drift.
export async function performBackup({ source, instance, client, storageTarget, openBackupStream }) {
  const spec = buildBackupSpec({ name: backupName() });
  await client.createBackup(instance, spec);
  const stream = await openBackupStream({ source, instance, backup: spec.name });
  const key = remoteKey(source.id, instance, spec.name);
  await storageTarget.upload(stream, key);
  // The copy on the source itself was only needed to produce the export —
  // Anvilonix's durable copy is the one just written to storageTarget. Best-
  // effort: a failure here must never fail a backup that already succeeded.
  await client.deleteBackup(instance, spec.name).catch(() => {});
  const { size } = await storageTarget.stat(key);
  return { name: spec.name, bytes: size };
}

// Additional off-site copy (Phase 3): local storage is already the durable,
// canonical copy by the time this runs, so this streams local -> remote
// rather than re-fetching from the Incus source a second time (which by now
// no longer even has a copy — performBackup deleted it). A sibling export,
// not folded into performBackup itself: the local write must never be gated
// on a remote target's availability.
export async function copyToRemote({ sourceId, instance, backupName: name, storageTarget, remoteUploader }) {
  const key = remoteKey(sourceId, instance, name);
  const stream = await storageTarget.download(key);
  await remoteUploader.upload(stream, key);
}
