import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const DEFAULTS = { host: '0.0.0.0', port: 8080, sessionSecret: '' };

export async function loadConfig(path) {
  try { return { ...DEFAULTS, ...JSON.parse(await readFile(path, 'utf8')) }; }
  catch (err) { if (err.code === 'ENOENT') return { ...DEFAULTS }; throw err; }
}

export async function saveConfig(path, cfg) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}
