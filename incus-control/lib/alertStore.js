import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DEFAULT_RULES } from './alertRules.js';

const HISTORY_CAP = 500;

export function createAlertStore(path) {
  let queue = Promise.resolve();

  function withDefaults(data) {
    data.config ||= { rules: { ...DEFAULT_RULES }, webhook: null };
    data.config.digest ||= { enabled: false, intervalHours: 24 };
    data.digestState ||= { lastRunAt: null, lastOk: null, lastError: null };
    return data;
  }
  async function read() {
    try { return withDefaults(JSON.parse(await readFile(path, 'utf8'))); }
    catch (err) { if (err.code === 'ENOENT') return withDefaults({ schemaVersion: 1, config: { rules: { ...DEFAULT_RULES }, webhook: null }, active: {}, history: [], evaluatorState: { seenRunning: [], backupRunCursor: {} } }); throw err; }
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
    async getConfig() { const d = await read(); return d.config; },
    async updateConfig(patch) {
      return mutate((data) => {
        data.config ||= { rules: { ...DEFAULT_RULES }, webhook: null };
        if (patch.rules) data.config.rules = { ...data.config.rules, ...patch.rules };
        if (patch.webhook !== undefined) data.config.webhook = patch.webhook;
        if (patch.digest) data.config.digest = { ...data.config.digest, ...patch.digest };
        return data.config;
      });
    },
    async getDigestState() { const d = await read(); return d.digestState; },
    async recordDigestRun({ at, ok, error = null }) {
      return mutate((data) => {
        data.digestState = { lastRunAt: at, lastOk: ok, lastError: ok ? null : error };
        return data.digestState;
      });
    },
    async getEvaluatorInputs() { const d = await read(); return { config: d.config, active: d.active || {}, evaluatorState: d.evaluatorState || { seenRunning: [], backupRunCursor: {} } }; },
    // One event reported by another app (Monitoring's service and resource alerts), kept in
    // the same history as the evaluator's so the activity log shows it.
    async appendHistory(event) {
      return mutate((data) => {
        data.history = [{ ...event, at: new Date().toISOString() }, ...(data.history || [])].slice(0, HISTORY_CAP);
        return true;
      });
    },
    async persistEvaluation({ active, historyAppend, evaluatorState, evaluation }) {
      return mutate((data) => {
        data.active = active;
        data.history = [...(historyAppend || []).map((h) => ({ ...h, at: h.resolvedAt || h.lastSeen || new Date().toISOString() })), ...(data.history || [])].slice(0, HISTORY_CAP);
        data.evaluatorState = evaluatorState;
        if (evaluation) data.evaluation = evaluation;
        return true;
      });
    },
    async topologySnapshot(serverId) {
      await queue;
      const data = await read();
      if (!data || typeof data !== 'object' || Array.isArray(data) || (data.active !== undefined && (!data.active || typeof data.active !== 'object' || Array.isArray(data.active)))) throw new Error('Invalid alert source');
      return { active: Object.values(data.active || {}).filter(alert => alert?.serverId === serverId),
        evaluation: Array.isArray(data.evaluation?.serverIds) && data.evaluation.serverIds.includes(serverId)
          ? { startedAt: data.evaluation.startedAt, completedAt: data.evaluation.completedAt } : null };
    },
    async snapshot() { const d = await read(); return { active: Object.values(d.active || {}), history: d.history || [] }; },
    async ack(key) {
      return mutate((data) => {
        const a = (data.active || {})[key];
        if (!a) return false;
        delete data.active[key];
        data.history = [{ ...a, state: 'resolved', resolvedAt: new Date().toISOString(), at: new Date().toISOString() }, ...(data.history || [])].slice(0, HISTORY_CAP);
        return true;
      });
    },
  };
}
