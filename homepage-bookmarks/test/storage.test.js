import assert from 'assert';
import { test } from 'node:test';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { ensureDir, readJSON, writeJSON } from '../lib/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDir = path.join(__dirname, '../.test-storage');

// Cleanup helper
async function cleanup() {
  try {
    await fs.rm(testDir, { recursive: true, force: true });
  } catch (e) {
    // ignore
  }
}

test('testEnsureDir', async () => {
  await cleanup();
  const testPath = path.join(testDir, 'nested', 'dir', 'structure');

  // Directory should not exist yet
  assert.rejects(
    async () => {
      await fs.stat(testPath);
    },
    { code: 'ENOENT' }
  );

  // Create directory
  await ensureDir(testPath);

  // Verify it exists
  const stats = await fs.stat(testPath);
  assert(stats.isDirectory());

  await cleanup();
});

test('testWriteAndReadJSON', async () => {
  await cleanup();
  const testFile = path.join(testDir, 'test.json');
  const testData = { name: 'test', value: 42, nested: { key: 'data' } };

  // Write data
  await writeJSON(testFile, testData);

  // Read it back
  const readData = await readJSON(testFile);

  // Verify match
  assert.deepStrictEqual(readData, testData);

  await cleanup();
});

test('testReadJSONThrowsOnMissing', async () => {
  await cleanup();
  const testFile = path.join(testDir, 'nonexistent.json');

  // readJSON should throw on missing file
  assert.rejects(
    () => readJSON(testFile),
    { code: 'ENOENT' }
  );

  await cleanup();
});

test('testWriteJSONAtomic', async () => {
  await cleanup();
  const testFile = path.join(testDir, 'atomic.json');

  // Write first version
  const data1 = { version: 1, timestamp: Date.now() };
  await writeJSON(testFile, data1);

  // Write second version
  const data2 = { version: 2, timestamp: Date.now() + 1000 };
  await writeJSON(testFile, data2);

  // Verify final version is correct (not partial, not first version)
  const finalData = await readJSON(testFile);
  assert.strictEqual(finalData.version, 2);
  assert.strictEqual(finalData.timestamp, data2.timestamp);

  await cleanup();
});
