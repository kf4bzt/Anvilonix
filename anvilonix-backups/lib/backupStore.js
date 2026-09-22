import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const stripTarget = ({ secretEnc: _secretEnc, ...safe }) => safe;
const stripSecretEnc = ({ secretEnc: _secretEnc, ...safe }) => safe;

export function createBackupStore(path) {
  let queue = Promise.resolve();
  const key = (sourceId, instance) => `${sourceId} ${instance}`;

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
    async markRun(sourceId, instance, { nextDueAt, lastRunAt } = {}) {
      return mutate((data) => {
        const k = key(sourceId, instance);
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
    // Patches an existing run in place, by id — for a run recorded as
    // 'running' up front (the trigger route's fire-and-poll pattern) and
    // updated to its real outcome once the backup actually finishes.
    async updateRun(id, patch) {
      return mutate((data) => {
        data.runs ||= [];
        const entry = data.runs.find((r) => r.id === id);
        if (!entry) return null;
        Object.assign(entry, patch);
        return entry;
      });
    },
    async listRuns({ limit = 100, sourceId, instance } = {}) {
      const d = await read();
      return (d.runs || []).filter((r) => (!sourceId || r.sourceId === sourceId) && (!instance || r.instance === instance)).slice(0, Math.min(Number(limit) || 100, 500));
    },
    async addTarget(record) {
      const id = randomUUID();
      return mutate((data) => { data.targets ||= {}; data.targets[id] = { id, ...record, createdAt: new Date().toISOString() }; return stripTarget(data.targets[id]); });
    },
    async listTargets() { const d = await read(); return Object.values(d.targets || {}).map(stripTarget); },
    async getTarget(id) { const d = await read(); const t = (d.targets || {})[id]; return t ? stripTarget(t) : null; },
    // Internal-only: returns secretEnc too. Never call from a route handler
    // directly — only from code building a live connection to the target.
    async getRawTarget(id) { const d = await read(); return (d.targets || {})[id] || null; },
    async updateTarget(id, patch) {
      const updated = await mutate((data) => {
        if (!data.targets || !data.targets[id]) return null;
        data.targets[id] = { ...data.targets[id], ...patch, id };
        return data.targets[id];
      });
      return updated ? stripTarget(updated) : null;
    },
    async deleteTarget(id) { return mutate((data) => { if (data.targets) delete data.targets[id]; return true; }); },
    async getPolicy(sourceId) { const d = await read(); return (d.policies || {})[sourceId] || null; },
    async listPolicies() { const d = await read(); return d.policies || {}; },
    async setPolicy(sourceId, policy) {
      return mutate((data) => {
        data.policies ||= {};
        data.policies[sourceId] = { ...policy, updatedAt: new Date().toISOString() };
        return data.policies[sourceId];
      });
    },
    async getWebhookConfig() { const d = await read(); return d.webhook ? stripSecretEnc(d.webhook) : null; },
    // Internal-only: returns secretEnc too. Never call from a route handler
    // directly — only from code building the auth header for a real POST.
    async getRawWebhookConfig() { const d = await read(); return d.webhook || null; },
    async setWebhookConfig(config) {
      return mutate((data) => {
        if (!config) { data.webhook = null; return null; }
        data.webhook = { ...config, updatedAt: new Date().toISOString() };
        return stripSecretEnc(data.webhook);
      });
    },
  };
}
