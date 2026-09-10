import { snapshotName, snapshotCreatedAtFromName } from './snapshotName.js';
import { toPrune } from './backupRetention.js';
import { pick, CONFIG_KEYS, HOST_CONFIG_KEYS } from './dockerRestore.js';

// Docker has no container-snapshot primitive — a snapshot here is a
// `docker commit` to a locally tagged image (container filesystem only;
// named volumes are NOT captured, unlike dockerBackup.js's volume tar
// export). Repo/tag are how the snapshot list and retention prune later
// find "ours" among every image on the host.
const REPO_PREFIX = 'anvilonix-snap-';
const safe = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').toLowerCase();
const repoFor = (instance) => `${REPO_PREFIX}${safe(instance)}`;

export async function performSnapshot({ client, instance }) {
  const name = snapshotName();
  await client.commitContainer(instance, repoFor(instance), name);
  return { name };
}

export async function listSnapshots({ client, instance }) {
  const repo = repoFor(instance);
  const all = await client.listImages();
  return (all || [])
    .filter((img) => (img.RepoTags || []).some((rt) => rt.startsWith(`${repo}:`)))
    .map((img) => {
      const tag = (img.RepoTags || []).find((rt) => rt.startsWith(`${repo}:`));
      const name = tag.slice(repo.length + 1);
      return { name, id: img.Id, createdAt: snapshotCreatedAtFromName(name) || new Date(img.Created * 1000).toISOString() };
    });
}

// Recreates the container from the committed image, the same scoped
// Config/HostConfig subset dockerRestore.js uses — one shared definition of
// "what's recreatable" for both restore paths. Volumes are dropped: a commit
// never captured them, so there is nothing to put back (the UI must say so
// up front, this is not a silent gap).
export async function restoreSnapshot({ client, instance, snapshotName: snap }) {
  let inspect = null;
  try { inspect = await client.inspectContainer(instance); }
  catch (e) { if (e.statusCode !== 404) throw e; }

  if (inspect) {
    await client.stopContainer(instance).catch(() => {});
    await client.removeContainer(instance);
  }

  const image = `${repoFor(instance)}:${snap}`;
  const body = inspect
    ? { ...pick(inspect.Config, CONFIG_KEYS), Image: image, HostConfig: pick(inspect.HostConfig, HOST_CONFIG_KEYS) }
    : { Image: image };
  await client.createContainer(instance, body);
  await client.startContainer(instance);
  return { name: snap };
}

export async function pruneSnapshotRetention({ client, instance, retention }) {
  if (!retention || (!retention.keepLast && !retention.keepDays)) return [];
  const existing = await listSnapshots({ client, instance });
  const prune = toPrune(existing, retention, Date.now());
  for (const name of prune) {
    const match = existing.find((s) => s.name === name);
    if (match) await client.removeImage(match.id).catch(() => {});
  }
  return prune;
}
