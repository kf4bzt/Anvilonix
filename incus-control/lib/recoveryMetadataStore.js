import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

function key(serverId, instanceName, snapshotName) {
  return `${serverId}\u0000${instanceName}\u0000${snapshotName}`;
}

export function createRecoveryMetadataStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return {}; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  return {
    async get(serverId, instanceName, snapshotName) {
      const data = await read();
      return data[key(serverId, instanceName, snapshotName)] || null;
    },
    async list(serverId, instanceName) {
      const data = await read();
      const prefix = `${serverId}\u0000${instanceName}\u0000`;
      return Object.fromEntries(Object.entries(data).filter(([entryKey]) => entryKey.startsWith(prefix)).map(([entryKey, value]) => [entryKey.slice(prefix.length), value]));
    },
    async set(serverId, instanceName, snapshotName, patch = {}) {
      const data = await read();
      const entryKey = key(serverId, instanceName, snapshotName);
      const current = data[entryKey] || {};
      data[entryKey] = {
        ...current,
        purpose: patch.purpose == null ? current.purpose || '' : String(patch.purpose).slice(0, 32),
        label: patch.label == null ? current.label || '' : String(patch.label).slice(0, 120),
        notes: patch.notes == null ? current.notes || '' : String(patch.notes).slice(0, 4000),
        milestone: patch.milestone == null ? !!current.milestone : !!patch.milestone,
        updatedAt: new Date().toISOString(),
      };
      await write(data);
      return data[entryKey];
    },
    async remove(serverId, instanceName, snapshotName) {
      const data = await read();
      const entryKey = key(serverId, instanceName, snapshotName);
      if (!(entryKey in data)) return false;
      delete data[entryKey];
      await write(data);
      return true;
    },
  };
}
