import { readFile, writeFile } from 'node:fs/promises';

export function defaultConfig() {
  return {
    host: '0.0.0.0',
    port: 8080,
    sessionSecret: '',
    // mTLS client credential used for every Incus server (paths on disk; a k8s Secret in prod).
    incus: {
      clientCertPath: 'data/tls/client.crt',
      clientKeyPath: 'data/tls/client.key',
    },
  };
}

function applyEnv(cfg) {
  if (process.env.SESSION_SECRET) cfg.sessionSecret = process.env.SESSION_SECRET;
  return cfg;
}

export async function loadConfig(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return applyEnv({ ...defaultConfig(), ...parsed, incus: { ...defaultConfig().incus, ...(parsed.incus || {}) } });
  } catch (err) {
    if (err.code === 'ENOENT') return applyEnv(defaultConfig());
    throw err;
  }
}

export async function saveConfig(configPath, cfg) {
  await writeFile(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return cfg;
}
