import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

// Schedule + run-history store for snapshots — a sibling to backupStore.js,
// not a section within it: snapshots have their own schedule/retention (no
// targetId, since a snapshot never leaves the source) and their own run log,
// deliberately kept in a separate file so the two concerns can't tangle.
export function createSnapshotStore(path) {
  let queue = Promise.resolve();
  const key = (sourceId, instance) => `${sourceId} ${instance}`;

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
    queue = run.catch(() => {});
    return run;
  }

  return {
    async getSchedule(sourceId, instance) { const d = await read(); return (d.schedules || {})[key(sourceId, instance)] || null; },
    async listSchedules() { const d = await read(); return d.schedules || {}; },
    async setSchedule(sourceId, instance, entry) {
      return mutate((data) => {
        data.schemaVersion = 1; data.schedules ||= {};
        const k = key(sourceId, instance);
        const merged = { ...(data.schedules[k] || {}), ...entry, updatedAt: new Date().toISOString() };
        data.schedules[k] = merged;
        return merged;
      });
    },
    async markRun(sourceId, instance, { nextDueAt, lastRunAt, deferredSince, deferralAlerted } = {}) {
      return mutate((data) => {
        const k = key(sourceId, instance);
        if (!data.schedules || !data.schedules[k]) return null;
        if (nextDueAt !== undefined) data.schedules[k].nextDueAt = nextDueAt;
        if (lastRunAt !== undefined) data.schedules[k].lastRunAt = lastRunAt;
        if (deferredSince !== undefined) { if (deferredSince) data.schedules[k].deferredSince = deferredSince; else delete data.schedules[k].deferredSince; }
        if (deferralAlerted !== undefined) { if (deferralAlerted) data.schedules[k].deferralAlerted = true; else delete data.schedules[k].deferralAlerted; }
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
    async listRuns({ limit = 100, sourceId, instance } = {}) {
      const d = await read();
      return (d.runs || []).filter((r) => (!sourceId || r.sourceId === sourceId) && (!instance || r.instance === instance)).slice(0, Math.min(Number(limit) || 100, 500));
    },
  };
}
