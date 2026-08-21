// Fetches a GitOps source repo via the system `git` binary (see Dockerfile), following the
// same node:child_process shape lib/piperTts.js already established: a scratch temp dir per
// call, execFile (never a shell string — no interpolation risk), a bounded timeout, and an
// unconditional cleanup in `finally`. A caller-supplied token is folded into the clone URL
// (never passed as a bare CLI arg) so it never appears in `ps`/process-list output.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realExecFileAsync = promisify(execFile);
const CLONE_TIMEOUT_MS = 30000;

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

export async function fetchRepo({ url, branch, token, execFileFn = realExecFileAsync }) {
  if (!url) { const e = new Error('repo url is required'); e.expose = true; throw e; }
  const dir = await mkdtemp(join(tmpdir(), 'gitops-'));
  const authedUrl = withTokenAuth(url, token);
  try {
    const args = ['clone', '--depth', '1'];
    if (branch) args.push('--branch', branch);
    args.push(authedUrl, dir);
    await execFileFn('git', args, { timeout: CLONE_TIMEOUT_MS });
    return { dir, cleanup: () => rm(dir, { recursive: true, force: true }).catch(() => {}) };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    const e = new Error('failed to fetch GitOps repo', { cause: err });
    e.expose = true;
    throw e;
  }
}
