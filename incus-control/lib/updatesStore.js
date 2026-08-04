import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createUpdatesStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); await fn(data); await write(data); });
    queue = run.catch(() => {});
    return run;
  }

  return {
    async snapshot() { const d = await read(); return { latestIncusVersion: d.latestIncusVersion ?? null, daemon: d.daemon || {}, images: d.images || {}, guestUpdates: d.guestUpdates || {} }; },
    async saveDaemonScan(perServerResults) { return mutate((data) => { data.daemon = perServerResults || {}; }); },
    async saveLatestVersion(versionInfo) { if (!versionInfo) return; return mutate((data) => { data.latestIncusVersion = versionInfo; }); },
    async saveImageScan(perServerImages) { return mutate((data) => { data.images = perServerImages || {}; }); },
    async saveGuestUpdateScan(perServerGuestUpdates) { return mutate((data) => { data.guestUpdates = perServerGuestUpdates || {}; }); },
    async saveGuestUpdateEntry(serverId, instanceName, entry) {
      return mutate((data) => {
        data.guestUpdates ||= {};
        data.guestUpdates[serverId] ||= {};
        data.guestUpdates[serverId][instanceName] = entry;
      });
    },
  };
}
