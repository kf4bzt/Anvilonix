import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const DEFAULTS = { host: '0.0.0.0', port: 8080, sessionSecret: '' };

// A SESSION_SECRET env var (a k8s Secret in prod) always wins over whatever's in
// the config file/ConfigMap — the secret itself should never live in a ConfigMap.
function applyEnv(cfg) {
  if (process.env.SESSION_SECRET) cfg.sessionSecret = process.env.SESSION_SECRET;
  return cfg;
}

export async function loadConfig(path) {
  try { return applyEnv({ ...DEFAULTS, ...JSON.parse(await readFile(path, 'utf8')) }); }
  catch (err) { if (err.code === 'ENOENT') return applyEnv({ ...DEFAULTS }); throw err; }
}

export async function saveConfig(path, cfg) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}
