import test from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { fetchRepo } from '../lib/gitopsFetch.js';

test('fetchRepo shells out to git clone --depth 1 with the branch and a fresh temp dir', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => { capturedArgs = { cmd, args }; return { stdout: '', stderr: '' }; };
  const { dir, cleanup } = await fetchRepo({ url: 'https://example.com/repo.git', branch: 'main', execFileFn });
  try {
    assert.equal(capturedArgs.cmd, 'git');
    assert.deepEqual(capturedArgs.args.slice(0, 3), ['clone', '--depth', '1']);
    assert.deepEqual(capturedArgs.args.slice(3, 5), ['--branch', 'main']);
    assert.equal(capturedArgs.args[5], 'https://example.com/repo.git');
    assert.equal(capturedArgs.args[6], dir);
    assert.ok((await stat(dir)).isDirectory());
  } finally { await cleanup(); }
});

test('fetchRepo omits --branch entirely when none is given', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => { capturedArgs = args; return {}; };
  const { cleanup } = await fetchRepo({ url: 'https://example.com/repo.git', execFileFn });
  try {
    assert.equal(capturedArgs.includes('--branch'), false);
  } finally { await cleanup(); }
});

test('fetchRepo folds a token into the URL as x-access-token, never as a separate CLI argument', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => { capturedArgs = args; return {}; };
  const { cleanup } = await fetchRepo({ url: 'https://example.com/repo.git', token: 'sk-secret-token', execFileFn });
  try {
    const urlArg = capturedArgs.find((a) => a.includes('example.com'));
    assert.match(urlArg, /^https:\/\/x-access-token:sk-secret-token@example\.com\/repo\.git$/);
    assert.equal(capturedArgs.some((a) => a === 'sk-secret-token'), false);
  } finally { await cleanup(); }
});

test('fetchRepo leaves a non-http(s) URL (e.g. ssh://) unchanged even when a token is given', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => { capturedArgs = args; return {}; };
  const { cleanup } = await fetchRepo({ url: 'ssh://git@example.com/repo.git', token: 'sk-secret-token', execFileFn });
  try {
    assert.equal(capturedArgs.includes('ssh://git@example.com/repo.git'), true);
  } finally { await cleanup(); }
});

test('fetchRepo rejects with an exposed error and cleans up its temp dir when the clone fails', async () => {
  let capturedDir;
  const execFileFn = async (cmd, args) => { capturedDir = args[args.length - 1]; throw new Error('git exited with code 128'); };
  await assert.rejects(
    () => fetchRepo({ url: 'https://example.com/repo.git', execFileFn }),
    (e) => e.expose === true && /failed to fetch GitOps repo/.test(e.message),
  );
  await assert.rejects(() => stat(capturedDir), /ENOENT/);
});

test('fetchRepo requires a url', async () => {
  await assert.rejects(
    () => fetchRepo({ execFileFn: async () => ({}) }),
    (e) => e.expose === true && /repo url is required/.test(e.message),
  );
});

test('cleanup() removes the temp directory', async () => {
  const execFileFn = async () => ({});
  const { dir, cleanup } = await fetchRepo({ url: 'https://example.com/repo.git', execFileFn });
  assert.ok((await stat(dir)).isDirectory());
  await cleanup();
  await assert.rejects(() => stat(dir), /ENOENT/);
});
