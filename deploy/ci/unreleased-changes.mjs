// Lists, for each app in the one-install bundle, the commits since its latest release tag
// (<app>-v<version>) that change files shipped in its image. Docs, tests and example
// configuration do not count. A change that waits too long for a release means docker-host
// keeps running older code (Anvilonix Deploy went two weeks without its build-info route).
//
// Usage: node deploy/ci/unreleased-changes.mjs [--check] [--max-age-days N]
//   --check  exit 1 when an app has shipped changes older than N days (default 7) that are
//            not in a release. CI runs it as a warning, never a failure.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { bundlePins } from './check-bundle.mjs';

const root = new URL('../../', import.meta.url);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

// Paths inside an app directory that are not part of its image or release.
const NOT_SHIPPED = [/\.md$/i, /(^|\/)docs\//, /(^|\/)tests?\//, /(^|\/)browser-tests\//, /(^|\/)\.env\.example$/, /(^|\/)docker-compose[^/]*\.ya?ml$/, /(^|\/)\.gitignore$/, /(^|\/)playwright\.config\./, /(^|\/)eslint\.config\./];
export const shipped = (file, app) => file.startsWith(`${app}/`) && !NOT_SHIPPED.some((re) => re.test(file.slice(app.length + 1)));

// commits: [{hash, date (ms), subject, files: [...]}], newest first.
export function unreleased(app, commits, { now = Date.now(), maxAgeDays = 7 } = {}) {
  const relevant = commits.filter((c) => c.files.some((f) => shipped(f, app)));
  const oldest = relevant.length ? Math.min(...relevant.map((c) => c.date)) : null;
  const ageDays = oldest === null ? 0 : (now - oldest) / 86400000;
  return { app, commits: relevant, ageDays, stale: relevant.length > 0 && ageDays > maxAgeDays };
}

function commitsSince(tag, app) {
  const out = git('log', '--format=%x1e%h%x1f%ct%x1f%s', '--name-only', `${tag}..HEAD`, '--', `${app}/`);
  return out.split('\x1e').filter(Boolean).map((block) => {
    const [head, ...files] = block.trim().split('\n');
    const [hash, ct, subject] = head.split('\x1f');
    return { hash, date: Number(ct) * 1000, subject, files: files.filter(Boolean) };
  });
}

function latestTag(app) {
  try { return git('describe', '--tags', '--abbrev=0', '--match', `${app}-v*`, 'HEAD'); } catch { return null; }
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const i = args.indexOf('--max-age-days'), maxAgeDays = i >= 0 ? Number(args[i + 1]) : 7;
  const apps = bundlePins(readFileSync(new URL('deploy/anvilonix/compose.yml', root), 'utf8')).map((p) => p.app);
  let stale = 0;
  for (const app of apps) {
    const tag = latestTag(app);
    if (!tag) { console.log(`${app}: no release tag found (fetch tags, or the history is too shallow)`); continue; }
    const r = unreleased(app, commitsSince(tag, app), { maxAgeDays });
    if (!r.commits.length) { console.log(`${app}: up to date with ${tag}`); continue; }
    if (r.stale) stale++;
    console.log(`${app}: ${r.commits.length} change${r.commits.length === 1 ? '' : 's'} since ${tag}, oldest ${Math.floor(r.ageDays)} day${Math.floor(r.ageDays) === 1 ? '' : 's'} ago${r.stale ? ` (over ${maxAgeDays} days: release it)` : ''}`);
    for (const c of r.commits) console.log(`  ${c.hash} ${new Date(c.date).toISOString().slice(0, 10)} ${c.subject}`);
  }
  if (check && stale) { console.log(`\n${stale} app${stale === 1 ? ' has' : 's have'} shipped changes waiting more than ${maxAgeDays} days for a release.`); process.exitCode = 1; }
}
