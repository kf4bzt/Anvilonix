import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createTemplateStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(list) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.tmp';
    await writeFile(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
    await rename(tmp, path);
  }
  return {
    list: read,
    async get(id) { return (await read()).find((x) => x.id === id); },
    async add({ name, spec, createdBy }) {
      const list = await read();
      const entry = { id: randomUUID(), name: String(name).trim(), spec: spec || {},
        createdBy: createdBy || null, createdAt: new Date().toISOString() };
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const t = list.find((x) => x.id === id);
      if (!t) return undefined;
      if ('name' in patch) t.name = String(patch.name).trim();
      if ('spec' in patch) t.spec = patch.spec || {};
      await write(list);
      return t;
    },
    async remove(id) {
      const list = await read();
      const i = list.findIndex((x) => x.id === id);
      if (i === -1) return false;
      list.splice(i, 1);
      await write(list);
      return true;
    },
  };
}
