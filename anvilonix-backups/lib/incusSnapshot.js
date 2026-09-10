import { snapshotName } from './snapshotName.js';
import { toPrune } from './backupRetention.js';

// Fast, on-source checkpoint — distinct from performBackup.js's export/
// upload/delete-on-source cycle. Nothing leaves the Incus host, so there is
// no storageTarget involved at all.
export async function performSnapshot({ client, instance }) {
  const name = snapshotName();
  await client.createSnapshot(instance, { name, stateful: false });
  return { name };
}

// Incus restores a snapshot in place (client.restoreSnapshot → PUT the
// instance itself) — unlike restoreBackup.js there is no delete/recreate:
// stop is still best-effort (an already-stopped instance is not a failure),
// but nothing here ever deletes the instance.
export async function restoreSnapshot({ client, instance, snapshotName: snap }) {
  await client.stopInstance(instance).catch(() => {});
  await client.restoreSnapshot(instance, snap);
  return { name: snap };
}

export async function pruneSnapshotRetention({ client, instance, retention }) {
  if (!retention || (!retention.keepLast && !retention.keepDays)) return [];
  const snapshots = await client.listSnapshots(instance);
  const existing = (snapshots || []).map((s) => ({ name: s.name, createdAt: s.created_at || '' }));
  const prune = toPrune(existing, retention, Date.now());
  for (const name of prune) await client.deleteSnapshot(instance, name).catch(() => {});
  return prune;
}
