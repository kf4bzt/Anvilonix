import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

// Serialize mutations and replace the file atomically. Never erase unreadable history.
export function createDeploymentStore(path) {
  let queue = Promise.resolve();
  async function read() {
    try {
      const records = JSON.parse(await readFile(path, 'utf8'));
      if (!Array.isArray(records)) throw new Error('Invalid deployment store');
      return records;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function mutate(action) {
    const result = queue.then(async () => {
      const records = await read();
      const value = action(records);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(records, null, 2), { mode: 0o600 });
      await rename(`${path}.tmp`, path);
      return value;
    });
    queue = result.catch(() => {});
    return result;
  }
  return {
    async list() { return (await read()).sort((a, b) => (b.deployedAt || '').localeCompare(a.deployedAt || '')); },
    add(record) { return mutate(records => { records.push(record); return record; }); },
    update(id, patch, { statuses } = {}) { return mutate(records => { const record = records.find(r => r.id === id); if (!record || (statuses && !statuses.includes(record.status))) return null; Object.assign(record, patch); return record; }); },
    remove(id) { return mutate(records => { const index = records.findIndex(r => r.id === id); if (index < 0) return false; records.splice(index, 1); return true; }); },
    async get(id) { return (await read()).find(r => r.id === id) || null; },
    _path: path,
  };
}
