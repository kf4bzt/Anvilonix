import { existsSync } from 'node:fs';
import { getFolder, resolveInFolder } from './folders.js';
import { sanitizeName } from './validate.js';
import { playbookCommand } from './command.js';

export function resolvePlaybookPath(cfg, { folderId, name }) {
  const folder = getFolder(cfg, folderId);
  if (!folder) throw new Error('unknown folderId');
  return resolveInFolder(folder, sanitizeName(name));
}

export function playbookRunSpec(cfg, { folderId, name, check = false }) {
  const playbookPath = resolvePlaybookPath(cfg, { folderId, name });
  const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
  const { cmd, args } = playbookCommand({
    playbookPath, inventoryPath, check: !!check, vaultPasswordFile: cfg.vaultPasswordFile || null,
  });
  return { cmd, args, target: `${folderId}:${name}` };
}
