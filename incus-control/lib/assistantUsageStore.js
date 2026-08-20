import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const HISTORY_CAP = 500;
const EMPTY_TOTAL = { inputTokens: 0, outputTokens: 0, turns: 0 };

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
      return { totals: d.totals || { ...EMPTY_TOTAL }, byProvider: d.byProvider || {}, history: d.history || [] };
    },
    async recordTurn({ at, userId, provider, model, inputTokens = 0, outputTokens = 0 }) {
      return mutate((data) => {
        data.totals ||= { ...EMPTY_TOTAL };
        data.totals.inputTokens += inputTokens;
        data.totals.outputTokens += outputTokens;
        data.totals.turns += 1;
        data.byProvider ||= {};
        const key = provider || 'unknown';
        data.byProvider[key] ||= { ...EMPTY_TOTAL };
        data.byProvider[key].inputTokens += inputTokens;
        data.byProvider[key].outputTokens += outputTokens;
        data.byProvider[key].turns += 1;
        data.history = [{ at, userId, provider, model, inputTokens, outputTokens }, ...(data.history || [])].slice(0, HISTORY_CAP);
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
