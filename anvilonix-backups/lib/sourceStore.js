import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const strip = ({ credEnc: _credEnc, ...safe }) => safe;

export function createSourceStore(path) {
  let queue = Promise.resolve();
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, sources: {} }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {}); // never poison the chain
    return run;
  }

  return {
    async add(record) {
      const id = randomUUID();
      return mutate((data) => { data.sources ||= {}; data.sources[id] = { id, ...record, createdAt: new Date().toISOString() }; return strip(data.sources[id]); });
    },
    async list() {
      const d = await read();
      return Object.values(d.sources || {}).map(strip);
    },
    async get(id) { const d = await read(); const s = (d.sources || {})[id]; return s ? strip(s) : null; },
    // Internal-only: returns credEnc too. Never call from a route handler directly —
    // only from a collector building a live connection.
    async getRaw(id) { const d = await read(); return (d.sources || {})[id] || null; },
    async update(id, patch) {
      const updated = await mutate((data) => {
        if (!data.sources || !data.sources[id]) return null;
        data.sources[id] = { ...data.sources[id], ...patch, id };
        return data.sources[id];
      });
      return updated ? strip(updated) : null;
    },
    async remove(id) { return mutate((data) => { if (data.sources) delete data.sources[id]; return true; }); },
  };
}
