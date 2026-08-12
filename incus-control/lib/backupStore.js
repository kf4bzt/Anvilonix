import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createBackupStore(path) {
  let queue = Promise.resolve();
  const key = (serverId, instance) => `${serverId} ${instance}`;

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, schedules: {}, runs: [], targets: {} }; throw err; }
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
    async addTarget(record) {
      const id = randomUUID();
      await mutate((data) => { data.targets ||= {}; data.targets[id] = { id, ...record }; return data.targets[id]; });
      const { secretEnc: _secretEnc, ...safe } = { id, ...record };
      return safe;
    },
    async listTargets() {
      const d = await read();
      return Object.values(d.targets || {}).map(({ secretEnc: _secretEnc, ...safe }) => safe);
    },
    async getTarget(id) { const d = await read(); return (d.targets || {})[id] || null; },
    async updateTarget(id, patch) {
      const updated = await mutate((data) => {
        if (!data.targets || !data.targets[id]) return null;
        data.targets[id] = { ...data.targets[id], ...patch, id };
        return data.targets[id];
      });
      if (!updated) return null;
      const { secretEnc: _secretEnc, ...safe } = updated;
      return safe;
    },
    async deleteTarget(id) { return mutate((data) => { if (data.targets) delete data.targets[id]; return true; }); },
    async flush() { return queue; },
  };
}
