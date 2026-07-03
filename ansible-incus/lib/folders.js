import { statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export function getFolder(cfg, id) {
  return cfg.playbookFolders.find((f) => f.id === id);
}

export function addFolder(cfg, { label, path }) {
  const absPath = resolve(path);
  let isDir = false;
  try { isDir = statSync(absPath).isDirectory(); } catch { isDir = false; }
  if (!isDir) throw new Error('path is not a directory');
  const entry = { id: randomUUID().slice(0, 8), label: String(label || path), path: absPath };
  cfg.playbookFolders.push(entry);
  return entry;
}

export function removeFolder(cfg, id) {
  if (id === 'default') throw new Error('cannot remove default folder');
  const i = cfg.playbookFolders.findIndex((f) => f.id === id);
  if (i === -1) throw new Error('folder not found');
  cfg.playbookFolders.splice(i, 1);
}

export function resolveInFolder(folder, name) {
  if (typeof name !== 'string' || !name || name.includes('/') ||
      name.includes('\\') || name.includes('..')) {
    throw new Error('invalid name');
  }
  const base = resolve(folder.path);
  const full = resolve(base, name);
  if (full === base || !full.startsWith(base + sep)) throw new Error('invalid name');
  return full;
}
