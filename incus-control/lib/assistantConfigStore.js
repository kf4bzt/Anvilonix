import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

const EMPTY = { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '', disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null };

export function createAssistantConfigStore(path) {
  let queue = Promise.resolve();

  async function read() {
    // Merge over EMPTY so a config file written before disabledActions existed
    // still gets a usable default rather than undefined.
    try { return { ...EMPTY, ...JSON.parse(await readFile(path, 'utf8')) }; }
    catch (err) { if (err.code === 'ENOENT') return { ...EMPTY }; throw err; }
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
    async getConfig() { return read(); },
    async setConfig(patch) {
      return mutate((data) => { Object.assign(data, patch); data.schemaVersion = 1; return data; });
    },
    async clearConfig() {
      return mutate((data) => { Object.assign(data, EMPTY); return data; });
    },
    async flush() { return queue; },
  };
}
