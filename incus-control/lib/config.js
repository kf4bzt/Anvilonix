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

export function validateConfig(cfg, { requireSecret = false } = {}) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') errors.push('configuration must be an object');
  if (!Number.isInteger(Number(cfg?.port)) || Number(cfg.port) < 1 || Number(cfg.port) > 65535) errors.push('port must be an integer between 1 and 65535');
  if (typeof cfg?.host !== 'string' || !cfg.host.trim()) errors.push('host is required');
  if (requireSecret && (typeof cfg?.sessionSecret !== 'string' || cfg.sessionSecret.length < 32)) errors.push('sessionSecret must contain at least 32 characters');
  if (cfg?.incus?.clientCertPath && typeof cfg.incus.clientCertPath !== 'string') errors.push('incus.clientCertPath must be a string');
  if (cfg?.incus?.clientKeyPath && typeof cfg.incus.clientKeyPath !== 'string') errors.push('incus.clientKeyPath must be a string');
  return { valid: errors.length === 0, errors };
}

function applyEnv(cfg) {
  if (process.env.SESSION_SECRET) cfg.sessionSecret = process.env.SESSION_SECRET;
  return cfg;
}

export async function loadConfig(configPath) {
  try {
    const raw = await readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    const cfg = applyEnv({ ...defaultConfig(), ...parsed, incus: { ...defaultConfig().incus, ...(parsed.incus || {}) } });
    const validation = validateConfig(cfg);
    if (!validation.valid) throw new Error(`invalid configuration: ${validation.errors.join('; ')}`);
    return cfg;
  } catch (err) {
    if (err.code === 'ENOENT') return applyEnv(defaultConfig());
    throw err;
  }
}

export async function saveConfig(configPath, cfg) {
  await writeFile(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  return cfg;
}
