import { readFile, writeFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';

export function createUserStore(path) {
  let users = [];
  let dirty = false;

  async function load() {
    try { users = JSON.parse(await readFile(path, 'utf8')); }
    catch { users = []; }
  }

  async function save() {
    if (!dirty) return;
    await writeFile(path, JSON.stringify(users, null, 2), 'utf8');
    dirty = false;
  }

  async function ensureLoaded() {
    if (!users.length) await load();
  }

  return {
    async findUser(username) {
      await ensureLoaded();
      return users.find(u => u.username === username) || null;
    },
    async verifyPassword(username, password) {
      const u = await this.findUser(username);
      if (!u) return null;
      if (await bcrypt.compare(password, u.hash)) return u;
      return null;
    },
    async addUser(username, password, role = 'admin') {
      await ensureLoaded();
      if (users.find(u => u.username === username)) throw new Error('user already exists');
      const hash = await bcrypt.hash(password, 10);
      users.push({ username, hash, role });
      dirty = true;
      await save();
      return { username, role };
    },
    async setRole(username, role) {
      await ensureLoaded();
      const u = users.find(x => x.username === username);
      if (!u) return null;
      u.role = role;
      dirty = true;
      await save();
      return { username, role };
    },
    async setPassword(username, password) {
      await ensureLoaded();
      const u = users.find(x => x.username === username);
      if (!u) return null;
      u.hash = await bcrypt.hash(password, 10);
      dirty = true;
      await save();
      return { username };
    },
    async removeUser(username) {
      await ensureLoaded();
      const i = users.findIndex(x => x.username === username);
      if (i < 0) return false;
      users.splice(i, 1);
      dirty = true;
      await save();
      return true;
    },
    async listUsers() {
      await ensureLoaded();
      return users.map(({ hash, ...rest }) => rest);
    },
    _path: path,
  };
}