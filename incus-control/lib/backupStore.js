import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createBackupStore(path) {
  let queue = Promise.resolve();
  const key = (serverId, instance) => `${serverId} ${instance}`;

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, schedules: {}, runs: [] }; throw err; }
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
    async getSchedule(serverId, instance) { const d = await read(); return (d.schedules || {})[key(serverId, instance)] || null; },
    async listSchedules() { const d = await read(); return d.schedules || {}; },
    async setSchedule(serverId, instance, entry) {
      return mutate((data) => {
        data.schemaVersion = 1; data.schedules ||= {};
        const k = key(serverId, instance);
        const merged = { ...(data.schedules[k] || {}), ...entry, updatedAt: new Date().toISOString() };
        data.schedules[k] = merged;
        return merged;
      });
    },
    async markRun(serverId, instance, { nextDueAt, lastRunAt } = {}) {
      return mutate((data) => {
        const k = key(serverId, instance);
        if (!data.schedules || !data.schedules[k]) return null;
        if (nextDueAt !== undefined) data.schedules[k].nextDueAt = nextDueAt;
        if (lastRunAt !== undefined) data.schedules[k].lastRunAt = lastRunAt;
        return data.schedules[k];
      });
    },
    async recordRun(run) {
      return mutate((data) => {
        data.runs ||= [];
        const entry = { id: randomUUID(), timestamp: new Date().toISOString(), ...run };
        data.runs.unshift(entry);
        data.runs = data.runs.slice(0, 500);
        return entry;
      });
    },
    async listRuns({ limit = 100, serverId, instance } = {}) {
      const d = await read();
      return (d.runs || []).filter((r) => (!serverId || r.serverId === serverId) && (!instance || r.instance === instance)).slice(0, Math.min(Number(limit) || 100, 500));
    },
    async flush() { return queue; },
  };
}
