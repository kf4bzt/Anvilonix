import { remoteKey } from './remoteKey.js';

// Restores a stored backup onto its Incus source. Deliberately not folded
// into performBackup.js — this is the inverse operation with its own,
// harder failure posture: stop is best-effort (an already-stopped instance
// is not a real failure), but delete and import both propagate real errors.
// A failed delete must never fall through to importing over a still-live
// instance.
export async function restoreBackup({ source, instance, backupName, client, storageTarget, restoreAs, target, replace } = {}) {
  const name = String(restoreAs || instance);
  const replacing = replace !== false && name === instance;
  if (!replacing) {
    let taken = false;
    try { await client.getInstance(name); taken = true; }
    catch (e) { if (e.statusCode !== 404) throw e; }
    if (taken) {
      const err = new Error(`instance "${name}" already exists`);
      err.statusCode = 409;
      err.expose = true;
      throw err;
    }
  } else {
    let exists = true;
    try { await client.getInstance(instance); }
    catch (e) { if (e.statusCode === 404) exists = false; else throw e; }
    if (exists) {
      await client.stopInstance(instance).catch(() => {});
      await client.deleteInstance(instance);
    }
  }

  const key = remoteKey(source.id, instance, backupName);
  const stream = await storageTarget.download(key);
  await client.restoreFromBackup(name, stream, target ? { target } : undefined);
  return { name: backupName, instance: name };
}
