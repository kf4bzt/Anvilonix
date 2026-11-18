import test from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { fetchRepo, describeGitError, fetchFile, commitAndPushFile, fetchPreviousFileVersion, deleteFile } from '../lib/gitopsFetch.js';

// A fake execFileFn that simulates a real working tree well enough for fetchFile/
// commitAndPushFile to exercise their real fs calls (write/read/mkdir) against a real temp
// dir, while only stubbing out the actual `git` binary invocations.
function fakeGit({ onCommit, onPush } = {}) {
  const calls = [];
  return {
    calls,
    fn: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (args.includes('commit') && onCommit) return onCommit();
      if (args[0] === 'push' && onPush) return onPush();
      return { stdout: '', stderr: '' };
    },
  };
}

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

test('fetchFile returns null for a file that does not exist in the cloned repo, and cleans up', async () => {
  let capturedDir;
  const execFileFn = async (cmd, args) => { capturedDir = args[args.length - 1]; return {}; };
  const content = await fetchFile({ url: 'https://example.com/repo.git', relPath: 'instances/missing.yaml', execFileFn });
  assert.equal(content, null);
  await assert.rejects(() => stat(capturedDir), /ENOENT/);
});

test('fetchFile returns the file content when it exists', async () => {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const execFileFn = async (cmd, args) => {
    const dir = args[args.length - 1];
    await mkdir(join(dir, 'instances'), { recursive: true });
    await writeFile(join(dir, 'instances', 'web.yaml'), 'name: web\n', 'utf8');
    return {};
  };
  const content = await fetchFile({ url: 'https://example.com/repo.git', relPath: 'instances/web.yaml', execFileFn });
  assert.equal(content, 'name: web\n');
});

test('fetchFile rejects a path that would escape the cloned repo, without ever calling git', async () => {
  let called = false;
  const execFileFn = async () => { called = true; return {}; };
  await assert.rejects(
    () => fetchFile({ url: 'https://example.com/repo.git', relPath: '../../etc/passwd', execFileFn }),
    (e) => e.expose === true,
  );
  assert.equal(called, false);
});

test('commitAndPushFile writes the file, then adds/commits (with -c author config)/pushes HEAD:<branch>', async () => {
  const { fn, calls } = fakeGit();
  const result = await commitAndPushFile({
    url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml',
    content: 'name: web\n', message: 'gitops: update instance "web"', execFileFn: fn,
  });
  assert.deepEqual(result, { pushed: true });
  const [clone, add, commit, push] = calls;
  assert.deepEqual(clone.args.slice(0, 3), ['clone', '--depth', '1']);
  assert.deepEqual(add.args, ['add', 'instances/web.yaml']);
  assert.equal(add.opts.cwd, clone.args[clone.args.length - 1]);
  assert.equal(commit.args[0], '-c');
  assert.match(commit.args[1], /^user\.name=/);
  assert.equal(commit.args[2], '-c');
  assert.match(commit.args[3], /^user\.email=/);
  assert.deepEqual(commit.args.slice(4), ['commit', '-m', 'gitops: update instance "web"']);
  assert.deepEqual(push.args, ['push', 'origin', 'HEAD:main']);
});

test('commitAndPushFile folds the token into the clone URL only, never into push args', async () => {
  const { fn, calls } = fakeGit();
  await commitAndPushFile({
    url: 'https://example.com/repo.git', branch: 'main', token: 'sk-secret', relPath: 'instances/web.yaml',
    content: 'name: web\n', message: 'msg', execFileFn: fn,
  });
  const clone = calls[0];
  assert.match(clone.args.find((a) => a.includes('example.com')), /x-access-token:sk-secret@/);
  const push = calls[calls.length - 1];
  assert.equal(push.args.some((a) => a.includes('sk-secret')), false);
});

test('commitAndPushFile rejects a path that would escape the cloned repo, without ever calling git', async () => {
  const { fn, calls } = fakeGit();
  await assert.rejects(
    () => commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: '../evil.yaml', content: 'x', message: 'm', execFileFn: fn }),
    (e) => e.expose === true,
  );
  assert.equal(calls.length, 0);
});

test('commitAndPushFile treats "nothing to commit" as a successful no-op and never pushes', async () => {
  const { fn, calls } = fakeGit({ onCommit: () => { const e = new Error('git exited 1'); e.stdout = 'nothing to commit, working tree clean\n'; throw e; } });
  const result = await commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', content: 'name: web\n', message: 'm', execFileFn: fn });
  assert.deepEqual(result, { pushed: false });
  assert.equal(calls.some((c) => c.args[0] === 'push'), false);
});

test('commitAndPushFile surfaces a rejected (non-fast-forward) push as a distinguishable, exposed error', async () => {
  const { fn } = fakeGit({ onPush: () => { const e = new Error('git exited 1'); e.stderr = '! [rejected] main -> main (fetch first)\n'; throw e; } });
  await assert.rejects(
    () => commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', content: 'name: web\n', message: 'm', execFileFn: fn }),
    (e) => e.code === 'push-rejected' && e.expose === true,
  );
});

test('commitAndPushFile surfaces a missing/insufficient credential push failure as a distinguishable, actionable error', async () => {
  const { fn } = fakeGit({ onPush: () => { const e = new Error('git exited 128'); e.stderr = "fatal: could not read Username for 'http://example.com': No such device or address\n"; throw e; } });
  await assert.rejects(
    () => commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', content: 'name: web\n', message: 'm', execFileFn: fn }),
    (e) => e.code === 'push-auth-failed' && e.expose === true && /access token with write permission/.test(e.message),
  );
});

test('commitAndPushFile cleans up its temp dir on both success and failure', async () => {
  const okFn = fakeGit().fn;
  let capturedDir;
  const okExec = async (cmd, args, opts) => { if (args[0] === 'clone') capturedDir = args[args.length - 1]; return okFn(cmd, args, opts); };
  await commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', content: 'name: web\n', message: 'm', execFileFn: okExec });
  await assert.rejects(() => stat(capturedDir), /ENOENT/);

  const { fn: failFn } = fakeGit({ onPush: () => { throw new Error('network error'); } });
  let failDir;
  const failExec = async (cmd, args, opts) => { if (args[0] === 'clone') failDir = args[args.length - 1]; return failFn(cmd, args, opts); };
  await assert.rejects(() => commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', content: 'name: web\n', message: 'm', execFileFn: failExec }));
  await assert.rejects(() => stat(failDir), /ENOENT/);
});

test('deleteFile removes the file via git rm, then commits (with -c author config)/pushes HEAD:<branch>', async () => {
  const { fn, calls } = fakeGit();
  await deleteFile({
    url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/verify-net.yaml',
    message: 'gitops: delete network "verify-net"', execFileFn: fn,
  });
  const [clone, rm, commit, push] = calls;
  assert.deepEqual(clone.args.slice(0, 3), ['clone', '--depth', '1']);
  assert.deepEqual(rm.args, ['rm', 'networks/verify-net.yaml']);
  assert.equal(rm.opts.cwd, clone.args[clone.args.length - 1]);
  assert.equal(commit.args[0], '-c');
  assert.match(commit.args[1], /^user\.name=/);
  assert.deepEqual(commit.args.slice(4), ['commit', '-m', 'gitops: delete network "verify-net"']);
  assert.deepEqual(push.args, ['push', 'origin', 'HEAD:main']);
});

test('deleteFile surfaces a nonexistent file as a distinguishable, exposed error, without ever committing', async () => {
  const execFileFn = async (cmd, args) => {
    if (args[0] === 'rm') { const e = new Error('git exited 128'); e.stderr = "fatal: pathspec 'networks/gone.yaml' did not match any files\n"; throw e; }
    return { stdout: '', stderr: '' };
  };
  await assert.rejects(
    () => deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/gone.yaml', message: 'm', execFileFn }),
    (e) => e.code === 'file-not-found' && e.expose === true,
  );
});

test('deleteFile rejects a path that would escape the cloned repo, without ever calling git', async () => {
  const { fn, calls } = fakeGit();
  await assert.rejects(
    () => deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: '../evil.yaml', message: 'm', execFileFn: fn }),
    (e) => e.expose === true,
  );
  assert.equal(calls.length, 0);
});

test('deleteFile surfaces a rejected (non-fast-forward) push as a distinguishable, exposed error', async () => {
  const { fn } = fakeGit({ onPush: () => { const e = new Error('git exited 1'); e.stderr = '! [rejected] main -> main (fetch first)\n'; throw e; } });
  await assert.rejects(
    () => deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/verify-net.yaml', message: 'm', execFileFn: fn }),
    (e) => e.code === 'push-rejected' && e.expose === true,
  );
});

test('deleteFile surfaces a missing/insufficient credential push failure as a distinguishable, actionable error', async () => {
  const { fn } = fakeGit({ onPush: () => { const e = new Error('git exited 128'); e.stderr = "fatal: could not read Username for 'http://example.com': No such device or address\n"; throw e; } });
  await assert.rejects(
    () => deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/verify-net.yaml', message: 'm', execFileFn: fn }),
    (e) => e.code === 'push-auth-failed' && e.expose === true && /access token with write permission/.test(e.message),
  );
});

test('deleteFile cleans up its temp dir on both success and failure', async () => {
  const okFn = fakeGit().fn;
  let capturedDir;
  const okExec = async (cmd, args, opts) => { if (args[0] === 'clone') capturedDir = args[args.length - 1]; return okFn(cmd, args, opts); };
  await deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/verify-net.yaml', message: 'm', execFileFn: okExec });
  await assert.rejects(() => stat(capturedDir), /ENOENT/);

  const { fn: failFn } = fakeGit({ onPush: () => { throw new Error('network error'); } });
  let failDir;
  const failExec = async (cmd, args, opts) => { if (args[0] === 'clone') failDir = args[args.length - 1]; return failFn(cmd, args, opts); };
  await assert.rejects(() => deleteFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'networks/verify-net.yaml', message: 'm', execFileFn: failExec }));
  await assert.rejects(() => stat(failDir), /ENOENT/);
});

test('fetchPreviousFileVersion does an unshallow fetch, then git log/git show to read the prior version', async () => {
  const calls = [];
  const execFileFn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (args[0] === 'log') return { stdout: 'sha-new\nsha-old\nsha-oldest\n', stderr: '' };
    if (args[0] === 'show') return { stdout: 'name: web\ncpu: "1"\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  const content = await fetchPreviousFileVersion({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', execFileFn });
  assert.equal(content, 'name: web\ncpu: "1"\n');
  const clone = calls.find((c) => c.args[0] === 'clone');
  const unshallow = calls.find((c) => c.args.includes('--unshallow'));
  const log = calls.find((c) => c.args[0] === 'log');
  const show = calls.find((c) => c.args[0] === 'show');
  assert.ok(clone, 'cloned first');
  assert.ok(unshallow, 'fetched full history for this call');
  assert.deepEqual(log.args, ['log', '--format=%H', '--', 'instances/web.yaml']);
  assert.deepEqual(show.args, ['show', 'sha-old:instances/web.yaml']);
});

test('fetchPreviousFileVersion throws a distinguishable, exposed error when fewer than 2 commits touch the path, without calling git show', async () => {
  let showCalled = false;
  const execFileFn = async (cmd, args) => {
    if (args[0] === 'log') return { stdout: 'sha-only\n', stderr: '' };
    if (args[0] === 'show') { showCalled = true; return { stdout: '', stderr: '' }; }
    return { stdout: '', stderr: '' };
  };
  await assert.rejects(
    () => fetchPreviousFileVersion({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', execFileFn }),
    (e) => e.code === 'no-previous-version' && e.expose === true,
  );
  assert.equal(showCalled, false);
});

test('fetchPreviousFileVersion rejects a path that would escape the cloned repo, without ever calling git', async () => {
  let called = false;
  const execFileFn = async () => { called = true; return { stdout: '', stderr: '' }; };
  await assert.rejects(
    () => fetchPreviousFileVersion({ url: 'https://example.com/repo.git', branch: 'main', relPath: '../evil.yaml', execFileFn }),
    (e) => e.expose === true,
  );
  assert.equal(called, false);
});

test('fetchPreviousFileVersion cleans up its temp dir on both success and failure', async () => {
  let capturedDir;
  const okExec = async (cmd, args) => {
    if (args[0] === 'clone') capturedDir = args[args.length - 1];
    if (args[0] === 'log') return { stdout: 'sha-new\nsha-old\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  await fetchPreviousFileVersion({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', execFileFn: okExec });
  await assert.rejects(() => stat(capturedDir), /ENOENT/);

  let failDir;
  const failExec = async (cmd, args) => {
    if (args[0] === 'clone') failDir = args[args.length - 1];
    if (args[0] === 'log') return { stdout: 'sha-only\n', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  await assert.rejects(() => fetchPreviousFileVersion({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'instances/web.yaml', execFileFn: failExec }));
  await assert.rejects(() => stat(failDir), /ENOENT/);
});

test('fetchFile/fetchRepo/commitAndPushFile never request an unshallow fetch (regression guard on the default-off full mode)', async () => {
  const calls = [];
  const execFileFn = async (cmd, args) => { calls.push(args); return { stdout: '', stderr: '' }; };
  await fetchRepo({ url: 'https://example.com/repo.git', execFileFn }).then((r) => r.cleanup());
  await fetchFile({ url: 'https://example.com/repo.git', relPath: 'a.yaml', execFileFn });
  await commitAndPushFile({ url: 'https://example.com/repo.git', branch: 'main', relPath: 'a.yaml', content: 'x', message: 'm', execFileFn });
  assert.equal(calls.some((args) => args.includes('--unshallow')), false);
});

test('fetchRepo includes git\'s reason, without the token or URL credentials', async () => {
  const execFileFn = async () => {
    const err = new Error('Command failed');
    err.stderr = "Cloning into '/tmp/x'...\nfatal: unable to access 'https://x-access-token:SECRET123@git.example.com/r.git/': server certificate verification failed. CAfile: none CRLfile: none\n";
    throw err;
  };
  await assert.rejects(
    () => fetchRepo({ url: 'https://git.example.com/r.git', token: 'SECRET123', execFileFn }),
    (e) => e.expose === true
      && /^failed to fetch GitOps repo: unable to access 'https:\/\/git\.example\.com\/r\.git\/': server certificate verification failed/.test(e.message)
      && !e.message.includes('SECRET123') && !e.message.includes('x-access-token'),
  );
});

test('describeGitError reports timeouts and falls back to the last stderr line', () => {
  assert.equal(describeGitError({ killed: true, signal: 'SIGTERM' }), 'timed out after 30 seconds');
  assert.equal(describeGitError({ stderr: 'warning: x\nremote: HTTP Basic: Access denied\n' }), 'remote: HTTP Basic: Access denied');
  assert.equal(describeGitError({ stderr: 'fatal: Remote branch main not found in upstream origin\n' }), 'Remote branch main not found in upstream origin');
  assert.equal(describeGitError(new Error('boom')), '');
});
