import { readFile, writeFile } from 'node:fs/promises';

export function defaultConfig() {
  return {
    host: '0.0.0.0',
    port: 8080,
    controllerIp: '',
    passwordHash: '',
    sessionSecret: '',
    playbookFolders: [{ id: 'default', label: 'Managed', path: 'data/playbooks' }],
    inventoryPath: 'data/inventory.ini',
    vaultPasswordFile: null,
    notify: { webhookUrl: null, on: 'failure' },
  };
}

export async function loadConfig(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8');
    return { ...defaultConfig(), ...JSON.parse(raw) };
  } catch (err) {
    if (err.code === 'ENOENT') return defaultConfig();
    throw err;
  }
}

export async function saveConfig(configPath, cfg) {
  await writeFile(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return cfg;
}
