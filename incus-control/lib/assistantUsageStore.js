import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const HISTORY_CAP = 500;
const EMPTY_TOTAL = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 0 };

export function createAssistantUsageStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { totals: { ...EMPTY_TOTAL }, byProvider: {}, history: [] }; throw err; }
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
    async snapshot() {
      const d = await read();
      // Merge over EMPTY_TOTAL rather than trusting stored shape as-is — data.json written
      // before cacheWriteTokens/cacheReadTokens existed would otherwise surface those as
      // undefined to every downstream reader (the cost calc in routes/assistantConfig.js,
      // the usage table in public/app.js).
      const normalize = (t) => ({ ...EMPTY_TOTAL, ...t });
      return {
        totals: normalize(d.totals || {}),
        byProvider: Object.fromEntries(Object.entries(d.byProvider || {}).map(([k, t]) => [k, normalize(t)])),
        history: d.history || [],
      };
    },
    async recordTurn({ at, userId, provider, model, inputTokens = 0, outputTokens = 0, cacheWriteTokens = 0, cacheReadTokens = 0 }) {
      return mutate((data) => {
        // ||= per-field, not just per-object: a data.json written before cacheWriteTokens/
        // cacheReadTokens existed has a totals/byProvider[key] object missing those two
        // keys specifically, and `undefined += n` silently produces NaN rather than n.
        const bump = (total) => {
          total.inputTokens ||= 0; total.outputTokens ||= 0; total.cacheWriteTokens ||= 0; total.cacheReadTokens ||= 0;
          total.inputTokens += inputTokens;
          total.outputTokens += outputTokens;
          total.cacheWriteTokens += cacheWriteTokens;
          total.cacheReadTokens += cacheReadTokens;
          total.turns += 1;
        };
        data.totals ||= { ...EMPTY_TOTAL };
        bump(data.totals);
        data.byProvider ||= {};
        const key = provider || 'unknown';
        data.byProvider[key] ||= { ...EMPTY_TOTAL };
        bump(data.byProvider[key]);
        data.history = [{ at, userId, provider, model, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens }, ...(data.history || [])].slice(0, HISTORY_CAP);
        return true;
      });
    },
    async reset() {
      return mutate((data) => {
        data.totals = { ...EMPTY_TOTAL };
        data.byProvider = {};
        data.history = [];
        return true;
      });
    },
  };
}
