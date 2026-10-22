import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, renameSync, mkdirSync } from 'node:fs';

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

// SQLite-backed stores with the same interface. One database file holds the operation
// journal, deployment records and custom templates, written transactionally instead of
// rewriting whole JSON files. Opt-in with WORKSPACE_STORE=sqlite: the nightly state-backup
// validator only accepts the JSON files, so this stays off until that is updated. Existing
// JSON files are imported once, then kept as `<name>.json.migrated`. Falls back to JSON
// where node:sqlite does not exist (Node < 22.5), so tests still run on older local Nodes.
const TABLES = {jobs: 'operations', deployments: 'deployments', customTemplates: 'custom_templates'};
const FILES = {jobs: 'operations.json', deployments: 'deployments.json', customTemplates: 'custom-templates.json'};
function sqliteTable(db, table, jsonPath) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, doc TEXT NOT NULL)`);
  const insert = db.prepare(`INSERT INTO ${table} (id, doc) VALUES (?, ?)`), one = db.prepare(`SELECT doc FROM ${table} WHERE id = ?`);
  const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const v = fn(); db.exec('COMMIT'); return v; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  if (existsSync(jsonPath) && !db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) {
    const records = JSON.parse(readFileSync(jsonPath, 'utf8')); // a corrupt file throws; never erase unreadable history
    if (!Array.isArray(records)) throw new Error(`Invalid ${jsonPath}`);
    tx(() => { for (const r of records) insert.run(String(r.id), JSON.stringify(r)); });
    renameSync(jsonPath, `${jsonPath}.migrated`);
  }
  return {
    async list() { return db.prepare(`SELECT doc FROM ${table} ORDER BY seq`).all().map(r => JSON.parse(r.doc)).sort((a, b) => (b.deployedAt || '').localeCompare(a.deployedAt || '')); },
    async add(record) { insert.run(String(record.id), JSON.stringify(record)); return record; },
    async update(id, patch, { statuses } = {}) {
      return tx(() => { const row = one.get(id); if (!row) return null; const record = JSON.parse(row.doc); if (statuses && !statuses.includes(record.status)) return null; Object.assign(record, patch); db.prepare(`UPDATE ${table} SET doc = ? WHERE id = ?`).run(JSON.stringify(record), id); return record; });
    },
    async remove(id) { return db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes > 0; },
    async get(id) { const row = one.get(id); return row ? JSON.parse(row.doc) : null; },
    _path: jsonPath,
  };
}
export function createStores(dir, mode = process.env.WORKSPACE_STORE) {
  let sqlite = null;
  if (mode === 'sqlite') try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { console.warn('[dashboard] node:sqlite unavailable; using JSON stores'); }
  if (!sqlite) return Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, createDeploymentStore(join(dir, f))]));
  mkdirSync(dir, {recursive: true});
  const db = new sqlite.DatabaseSync(join(dir, 'workspace.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  return Object.fromEntries(Object.entries(TABLES).map(([k, t]) => [k, sqliteTable(db, t, join(dir, FILES[k]))]));
}
