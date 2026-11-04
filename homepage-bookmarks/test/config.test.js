import assert from 'assert';
import { test } from 'node:test';
import path from 'path';
import { APP_ROOT, configPath, dataPath } from '../lib/config.js';

test('configPath defaults to config.json in the app directory', () => {
  assert.strictEqual(configPath({}), path.join(APP_ROOT, 'config.json'));
});

test('CONFIG_PATH selects another config file', () => {
  assert.strictEqual(configPath({ CONFIG_PATH: '/etc/homepage-bookmarks/config.json' }), '/etc/homepage-bookmarks/config.json');
});

test('a relative dataDir resolves from the app directory', () => {
  assert.strictEqual(dataPath({ dataDir: './data' }, 'users.json'), path.join(APP_ROOT, 'data', 'users.json'));
  assert.strictEqual(dataPath({}, 'users.json'), path.join(APP_ROOT, 'data', 'users.json'));
});

test('an absolute dataDir is used as is', () => {
  assert.strictEqual(dataPath({ dataDir: '/var/lib/homepage-bookmarks' }, 'bookmarks.json'), '/var/lib/homepage-bookmarks/bookmarks.json');
});
