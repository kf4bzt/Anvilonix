import { existsSync } from 'node:fs';
import { getFolder, resolveInFolder } from './folders.js';
import { sanitizeName } from './validate.js';
import { playbookCommand } from './command.js';

export function playbookRunSpec(cfg, { folderId, name, check = false }) {
  const folder = getFolder(cfg, folderId);
  if (!folder) throw new Error('unknown folderId');
  const playbookPath = resolveInFolder(folder, sanitizeName(name));
  const inventoryPath = cfg.inventoryPath && existsSync(cfg.inventoryPath) ? cfg.inventoryPath : null;
  const { cmd, args } = playbookCommand({
    playbookPath, inventoryPath, check: !!check, vaultPasswordFile: cfg.vaultPasswordFile || null,
  });
  return { cmd, args, target: `${folderId}:${name}` };
}
