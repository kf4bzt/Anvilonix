import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where the JSON stores live. Defaults to the app's own data/ directory (the
// Docker image mounts it at /app/data); a systemd install sets DATA_DIR to
// its StateDirectory so the code can stay read-only.
const APP_DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export function dataDir(env = process.env) {
  return env.DATA_DIR || APP_DATA_DIR;
}

export function dataPath(name, env = process.env) {
  return join(dataDir(env), name);
}
