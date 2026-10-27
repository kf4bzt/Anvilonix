import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = join(__dirname, '..', 'data', 'loadbalancers.json');

export function createLoadBalancerStore(dataPath = DEFAULT_PATH) {
  function ensureFile() {
    const dir = dirname(dataPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    if (!existsSync(dataPath)) writeFileSync(dataPath, '[]', 'utf8');
  }

  function readAll() {
    ensureFile();
    try { return JSON.parse(readFileSync(dataPath, 'utf8')); }
    catch { return []; }
  }

  function writeAll(arr) {
    ensureFile();
    writeFileSync(dataPath, JSON.stringify(arr, null, 2), 'utf8');
  }

  return {
    list() { return readAll(); },
    get(name) { return readAll().find(lb => lb.name === name); },
    async save(lb) {
      const all = readAll();
      const idx = all.findIndex(x => x.name === lb.name);
      if (idx >= 0) all[idx] = lb;
      else all.push(lb);
      writeAll(all);
    },
    async delete(name) {
      const all = readAll().filter(x => x.name !== name);
      writeAll(all);
    },
  };
}