import fs from 'fs/promises';
import path from 'path';
import { randomBytes } from 'crypto';

/**
 * Creates a directory recursively if it doesn't exist.
 * @param {string} dirpath - The directory path to create
 * @returns {Promise<void>}
 */
export async function ensureDir(dirpath) {
  await fs.mkdir(dirpath, { recursive: true });
}

/**
 * Reads and parses a JSON file.
 * @param {string} filepath - The path to the JSON file
 * @returns {Promise<object>} The parsed JSON object
 * @throws {Error} If file not found (code: 'ENOENT') or JSON parse error
 */
export async function readJSON(filepath) {
  const content = await fs.readFile(filepath, 'utf-8');
  return JSON.parse(content);
}

/**
 * Atomically writes an object as JSON to a file.
 * Uses atomic write pattern: write to temp file, then rename.
 * @param {string} filepath - The target file path
 * @param {object} obj - The object to write
 * @returns {Promise<void>}
 */
export async function writeJSON(filepath, obj) {
  // Ensure directory exists
  const dir = path.dirname(filepath);
  await ensureDir(dir);

  // Generate unique temp filename
  const tempFilename = `${path.basename(filepath)}.tmp.${randomBytes(8).toString('hex')}`;
  const tempPath = path.join(dir, tempFilename);

  // Write to temp file
  const jsonString = JSON.stringify(obj, null, 2);
  await fs.writeFile(tempPath, jsonString, 'utf-8');

  // Atomic rename to final path
  await fs.rename(tempPath, filepath);
}
