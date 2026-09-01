import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createOperationalStore(path) {
  let queue = Promise.resolve();
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, recommendations: {}, audit: [] }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => {
      const data = await read();
      const result = await fn(data);
      await write(data);
      return result;
    });
    // Callers await `run` (which may reject), but the serialization chain advances on
    // `run.catch(...)` so a single failed read/write can't permanently poison `queue`
    // and silently drop every subsequent mutation.
    queue = run.catch(() => {});
    return run;
  }
  return {
    async listRecommendationStates({ serverId, username }) {
      const data = await read();
      const prefix = `${serverId}\u0000${username}\u0000`;
      return Object.fromEntries(Object.entries(data.recommendations || {}).filter(([k]) => k.startsWith(prefix)).map(([k,v]) => [k.slice(prefix.length), v]));
    },
    async setRecommendationState({ serverId, username, key, status, note = '' }) {
      if (!['open','resolved','dismissed'].includes(status)) throw Object.assign(new Error('invalid recommendation status'), { statusCode: 400, expose: true });
      return mutate((data) => {
        data.schemaVersion = 1; data.recommendations ||= {}; data.audit ||= [];
        const storageKey = `${serverId}\u0000${username}\u0000${String(key).slice(0, 300)}`;
        const current = data.recommendations[storageKey] || { createdAt: new Date().toISOString() };
        const entry = { ...current, status, note: String(note).slice(0, 500), updatedAt: new Date().toISOString() };
        data.recommendations[storageKey] = entry;
        return entry;
      });
    },
    async appendAudit(event) {
      return mutate((data) => {
        data.audit ||= [];
        const entry = { id: randomUUID(), timestamp: new Date().toISOString(), ...event };
        data.audit.unshift(entry);
        data.audit = data.audit.slice(0, 2000);
        return entry;
      });
    },
    async listAudit({ limit = 100, type, username, outcome, serverId } = {}) {
      const data = await read();
      return (data.audit || []).filter((e) => (!type || e.type === type) && (!username || e.username === username) && (!outcome || e.outcome === outcome) && (!serverId || e.serverId === serverId)).slice(0, Math.min(Number(limit) || 100, 500));
    },
    async flush() { return queue; },
    async readiness() { const data = await read(); return { schemaVersion: data.schemaVersion || 1, writable: true }; },
  };
}
