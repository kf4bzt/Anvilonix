import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createUpdatesStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { latestIncusVersion: null, daemon: {} }; throw err; }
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
    async snapshot() { return read(); },
    async saveDaemonScan(perServerResults) { return mutate((data) => { data.daemon = perServerResults || {}; }); },
    async saveLatestVersion(versionInfo) { if (!versionInfo) return; return mutate((data) => { data.latestIncusVersion = versionInfo; }); },
  };
}
