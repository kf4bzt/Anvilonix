import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const norm = (u) => String(u || '').trim().toLowerCase();

// Allowed username charset — shared by the API (routes/users.js) and `npm run init` (bin/init.js).
export const USERNAME_RE = /^[A-Za-z0-9._-]+$/;

export function createUserStore(path) {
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
    async getByUsername(username) {
      const u = norm(username);
      return (await read()).find((x) => norm(x.username) === u);
    },
    async get(id) { return (await read()).find((x) => x.id === id); },
    async add({ username, passwordHash, role }) {
      const list = await read();
      if (list.some((x) => norm(x.username) === norm(username))) throw new Error('username exists');
      const entry = { id: randomUUID(), username: String(username).trim(), passwordHash, role, createdAt: new Date().toISOString() };
      list.push(entry);
      await write(list);
      return entry;
    },
    async update(id, patch) {
      const list = await read();
      const u = list.find((x) => x.id === id);
      if (!u) return undefined;
      if ('role' in patch) u.role = patch.role;
      if ('passwordHash' in patch) u.passwordHash = patch.passwordHash;
      // Two-factor state; null removes it.
      for (const k of ['totp', 'totpPending']) if (k in patch) { if (patch[k] === null) delete u[k]; else u[k] = patch[k]; }
      await write(list);
      return u;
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
