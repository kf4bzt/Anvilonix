import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

// The app's own directory: config.json and a relative dataDir resolve from here.
export const APP_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Path of the config file: CONFIG_PATH, or config.json next to server.js.
 * @returns {string}
 */
export function configPath(env = process.env) {
  return env.CONFIG_PATH || path.join(APP_ROOT, 'config.json');
}

/**
 * Reads and parses the config file.
 * @returns {Promise<object>}
 * @throws {Error} If the file is missing or not valid JSON
 */
export async function loadConfig(env = process.env) {
  return JSON.parse(await fs.readFile(configPath(env), 'utf-8'));
}

/**
 * Path of a data file. dataDir may be absolute (e.g. /var/lib/homepage-bookmarks)
 * or relative to the app directory (the default ./data).
 * @param {object} config - The loaded config
 * @param {string} name - The data file name
 * @returns {string}
 */
export function dataPath(config, name) {
  return path.resolve(APP_ROOT, config.dataDir || './data', name);
}
