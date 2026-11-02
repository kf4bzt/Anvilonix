import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createTemplateStore(path) {
  let queue = Promise.resolve();
  async function read() {
    try {
      const templates = JSON.parse(await readFile(path, 'utf8'));
      if (!Array.isArray(templates)) throw new Error('Template store must contain an array');
      return templates;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function mutate(action) {
    const result = queue.then(async () => {
      const templates = await read();
      const value = action(templates);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(templates, null, 2), { mode: 0o600 });
      await rename(`${path}.tmp`, path);
      return value;
    });
    queue = result.catch(() => {});
    return result;
  }
  return {
    list: read,
    async get(id) { return (await read()).find(t => t.id === id) || null; },
    add(template) {
      return mutate(templates => {
        if (templates.some(t => t.id === template.id)) throw Object.assign(new Error('Template id already exists; choose a new id to import a variant'), { statusCode: 409 });
        templates.push(template);
        return template;
      });
    },
    remove(id) { return mutate(templates => { const i = templates.findIndex(t => t.id === id); if (i < 0) return false; templates.splice(i, 1); return true; }); },
    _path: path,
  };
}
