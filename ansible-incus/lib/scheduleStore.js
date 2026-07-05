import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createScheduleStore(path) {
  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(list) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(list, null, 2) + '\n', 'utf8');
  }
  return {
    list: read,
    async add({ folderId, playbook, cron, enabled = true }) {
      const entry = { id: randomUUID(), folderId, playbook, cron, enabled, lastRun: null, lastResult: null };
      const list = await read();
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const entry = list.find((s) => s.id === id);
      if (!entry) return undefined;
      Object.assign(entry, patch);
      await write(list);
      return entry;
    },
    async remove(id) {
      const list = await read();
      const i = list.findIndex((s) => s.id === id);
      if (i === -1) return false;
      list.splice(i, 1);
      await write(list);
      return true;
    },
  };
}
