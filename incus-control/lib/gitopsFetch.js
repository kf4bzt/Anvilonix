// Fetches (and, for the file editor, writes back to) a GitOps source repo via the system `git`
// binary (see Dockerfile): a scratch temp dir per call, execFile (never a shell string — no interpolation
// risk), a bounded timeout, and an unconditional cleanup in `finally`. A caller-supplied token is
// folded into the clone URL (never passed as a bare CLI arg) so it never appears in `ps`/
// process-list output.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep, normalize } from 'node:path';

const realExecFileAsync = promisify(execFile);
const CLONE_TIMEOUT_MS = 30000;
const GIT_TIMEOUT_MS = 30000;

// Folds an access token into an https:// URL as `https://x-access-token:<token>@host/...` —
// the conventional form GitHub/GitLab/etc. accept for token-based HTTPS auth. Left unchanged
// for a non-http(s) URL (e.g. an ssh:// remote, which this doesn't attempt to support in v1).
function withTokenAuth(url, token) {
  if (!token) return url;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    u.username = 'x-access-token';
    u.password = token;
    return u.toString();
  } catch {
    return url;
  }
}

// Turns a failed git call into a short, safe reason for the UI: git's last "fatal:" line
// (or its last stderr line), with the token and any user:password@ in URLs removed.
export function describeGitError(err, token) {
  if (err?.killed || err?.signal === 'SIGTERM') return `timed out after ${CLONE_TIMEOUT_MS / 1000} seconds`;
  const lines = String(err?.stderr || '').split('\n').map((l) => l.trim()).filter(Boolean);
  let reason = [...lines].reverse().find((l) => /^fatal:/i.test(l)) || lines.at(-1) || '';
  reason = reason.replace(/^fatal:\s*/i, '');
  if (token) reason = reason.split(token).join('***');
  reason = reason.replace(/(\/\/)[^\/@\s]+@/g, '$1');
  return reason.length > 300 ? `${reason.slice(0, 297)}...` : reason;
}

async function cloneRepo(url, branch, token, execFileFn, { full = false } = {}) {
  if (!url) { const e = new Error('repo url is required'); e.expose = true; throw e; }
  const dir = await mkdtemp(join(tmpdir(), 'gitops-'));
  const authedUrl = withTokenAuth(url, token);
  try {
    const args = ['clone', '--depth', '1'];
    if (branch) args.push('--branch', branch);
    args.push(authedUrl, dir);
    await execFileFn('git', args, { timeout: CLONE_TIMEOUT_MS });
    // Only when the caller genuinely needs history (e.g. reading a file's previous version) —
    // every other caller stays on the cheap shallow clone above.
    if (full) await execFileFn('git', ['fetch', '--unshallow'], { cwd: dir, timeout: CLONE_TIMEOUT_MS });
    return dir;
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    const reason = describeGitError(err, token);
    const e = new Error(reason ? `failed to fetch GitOps repo: ${reason}` : 'failed to fetch GitOps repo', { cause: err });
    e.expose = true;
    throw e;
  }
}

// Structural check, independent of any real directory, so a bad path is rejected before this
// module ever clones anything (no wasted network call, and no repo state to leak into an error).
function assertSafeRelPath(relPath) {
  if (!relPath || typeof relPath !== 'string') { const e = new Error('a file path is required'); e.expose = true; throw e; }
  const normalized = normalize(relPath);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('..' + sep) || normalized.startsWith(sep)) {
    const e = new Error('invalid file path'); e.expose = true; throw e;
  }
}

// Defense in depth: re-resolves relPath against the real cloned dir and throws if it would
// still escape it — holds even if a future caller skips the pre-clone structural check above.
function resolveInsideRepo(dir, relPath) {
  const resolved = resolve(dir, relPath);
  if (resolved !== dir && !resolved.startsWith(dir + sep)) {
    const e = new Error('invalid file path'); e.expose = true; throw e;
  }
  return resolved;
}

export async function fetchRepo({ url, branch, token, execFileFn = realExecFileAsync }) {
  const dir = await cloneRepo(url, branch, token, execFileFn);
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }).catch(() => {}) };
}

// Reads one file out of the repo for the "edit existing" flow. A file that doesn't exist yet
// is a normal case (start the editor from a template), not an error — returns null for it.
export async function fetchFile({ url, branch, token, relPath, execFileFn = realExecFileAsync }) {
  assertSafeRelPath(relPath);
  const dir = await cloneRepo(url, branch, token, execFileFn);
  try {
    const full = resolveInsideRepo(dir, relPath);
    try {
      return await readFile(full, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Reads the version of relPath immediately before its current tip commit — the "previous
// version" a one-file revert restores. Needs full history (a depth-1 clone has no prior
// commits to read from at all), so this is the one caller that asks cloneRepo for `full`.
export async function fetchPreviousFileVersion({ url, branch, token, relPath, execFileFn = realExecFileAsync }) {
  assertSafeRelPath(relPath);
  const dir = await cloneRepo(url, branch, token, execFileFn, { full: true });
  try {
    const { stdout } = await execFileFn('git', ['log', '--format=%H', '--', relPath], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    const shas = stdout.trim().split('\n').filter(Boolean);
    if (shas.length < 2) {
      const e = new Error('no earlier version of this file exists in git history');
      e.code = 'no-previous-version';
      e.expose = true;
      throw e;
    }
    const { stdout: content } = await execFileFn('git', ['show', `${shas[1]}:${relPath}`], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    return content;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Clones, writes relPath, commits, and pushes to branch — the write path behind the in-app
// GitOps file editor. Author identity is passed via `-c` (never global git config or shell
// interpolation) so this works against a repo/host with no configured git identity.
export async function commitAndPushFile({
  url, branch, token, relPath, content, message,
  authorName = 'incus-control', authorEmail = 'incus-control@localhost',
  execFileFn = realExecFileAsync,
}) {
  assertSafeRelPath(relPath);
  const dir = await cloneRepo(url, branch, token, execFileFn);
  try {
    const full = resolveInsideRepo(dir, relPath);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, 'utf8');
    await execFileFn('git', ['add', relPath], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    try {
      await execFileFn('git', [
        '-c', `user.name=${authorName}`,
        '-c', `user.email=${authorEmail}`,
        'commit', '-m', message,
      ], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    } catch (err) {
      const text = `${err.stdout || ''}${err.stderr || ''}${err.message || ''}`;
      if (/nothing to commit/i.test(text)) return { pushed: false };
      const e = new Error('failed to commit GitOps file', { cause: err });
      e.expose = true;
      throw e;
    }
    try {
      await execFileFn('git', ['push', 'origin', `HEAD:${branch}`], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    } catch (err) {
      const text = `${err.stdout || ''}${err.stderr || ''}${err.message || ''}`;
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(text)) {
        const e = new Error('the repo has changed since this file was fetched — reload and try again', { cause: err });
        e.code = 'push-rejected';
        e.expose = true;
        throw e;
      }
      // A repo that's readable without a token (fine for the reconciler's read-only clone)
      // still requires one to push — surface that plainly instead of a bare git auth error.
      if (/could not read username|could not read password|authentication failed|403|401/i.test(text)) {
        const e = new Error('push was rejected — this repo requires an access token with write permission; add one in the GitOps repo config', { cause: err });
        e.code = 'push-auth-failed';
        e.expose = true;
        throw e;
      }
      const e = new Error('failed to push GitOps file', { cause: err });
      e.expose = true;
      throw e;
    }
    return { pushed: true };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Clones, removes relPath, commits, and pushes to branch — the delete half of the in-app
// GitOps file editor, sibling to commitAndPushFile above. No "nothing to commit" case to
// handle here (unlike commitAndPushFile) — removing a file that exists always produces a
// change; a file that's already gone is its own distinct error instead.
export async function deleteFile({
  url, branch, token, relPath, message,
  authorName = 'incus-control', authorEmail = 'incus-control@localhost',
  execFileFn = realExecFileAsync,
}) {
  assertSafeRelPath(relPath);
  const dir = await cloneRepo(url, branch, token, execFileFn);
  try {
    resolveInsideRepo(dir, relPath);
    try {
      await execFileFn('git', ['rm', relPath], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    } catch (err) {
      const text = `${err.stdout || ''}${err.stderr || ''}${err.message || ''}`;
      if (/did not match any files|pathspec.*did not match/i.test(text)) {
        const e = new Error('this file no longer exists in the repo', { cause: err });
        e.code = 'file-not-found';
        e.expose = true;
        throw e;
      }
      throw err;
    }
    try {
      await execFileFn('git', [
        '-c', `user.name=${authorName}`,
        '-c', `user.email=${authorEmail}`,
        'commit', '-m', message,
      ], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    } catch (err) {
      const e = new Error('failed to commit GitOps file deletion', { cause: err });
      e.expose = true;
      throw e;
    }
    try {
      await execFileFn('git', ['push', 'origin', `HEAD:${branch}`], { cwd: dir, timeout: GIT_TIMEOUT_MS });
    } catch (err) {
      const text = `${err.stdout || ''}${err.stderr || ''}${err.message || ''}`;
      if (/\[rejected\]|non-fast-forward|fetch first/i.test(text)) {
        const e = new Error('the repo has changed since this file was fetched — reload and try again', { cause: err });
        e.code = 'push-rejected';
        e.expose = true;
        throw e;
      }
      if (/could not read username|could not read password|authentication failed|403|401/i.test(text)) {
        const e = new Error('push was rejected — this repo requires an access token with write permission; add one in the GitOps repo config', { cause: err });
        e.code = 'push-auth-failed';
        e.expose = true;
        throw e;
      }
      const e = new Error('failed to push GitOps file deletion', { cause: err });
      e.expose = true;
      throw e;
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
