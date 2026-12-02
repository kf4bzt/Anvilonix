// Each app's browser job runs in mcr.microsoft.com/playwright:vX.Y.Z-noble, which must
// carry the same version as that app's @playwright/test devDependency. A bump on one
// side alone produces browser/protocol failures that look unrelated to the upgrade.
// Usage: node deploy/ci/check-playwright-tag.mjs
import { existsSync, readFileSync } from 'node:fs';

const IMAGE = /mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble/;

// Walks .gitlab-ci.yml one top-level job at a time, pairing the Playwright image
// with the job's APP variable so each app is compared against its own pin.
export function playwrightJobs(ci) {
  const jobs = [];
  let current = null;
  for (const line of ci.split('\n')) {
    const header = line.match(/^([A-Za-z0-9_.:-]+):\s*$/);
    if (header) {
      current = { job: header[1], lines: [] };
      jobs.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return jobs
    .map(({ job, lines }) => {
      const text = lines.join('\n');
      const version = text.match(IMAGE)?.[1];
      if (!version) return null;
      return { job, app: text.match(/\bAPP:\s*([a-z0-9-]+)/)?.[1] ?? null, version };
    })
    .filter(Boolean);
}

export function playwrightProblems({ ci, versions }) {
  const problems = [];
  const jobs = playwrightJobs(ci);
  if (jobs.length === 0) problems.push('no Playwright image found in .gitlab-ci.yml');
  for (const { job, app, version } of jobs) {
    if (!app) {
      problems.push(`${job}: Playwright image has no APP variable, so its pin cannot be checked`);
      continue;
    }
    const pinned = versions[app];
    if (!pinned) {
      problems.push(`${job}: ${app}/package.json does not pin @playwright/test`);
    } else if (version !== pinned) {
      problems.push(`${job}: image v${version} does not match ${app}/package.json @playwright/test ${pinned}`);
    }
  }
  return problems;
}

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

if (import.meta.url === `file://${process.argv[1]}`) {
  const ci = read('.gitlab-ci.yml');
  const versions = {};
  for (const { app } of playwrightJobs(ci)) {
    if (!app || app in versions) continue;
    const path = new URL(`${app}/package.json`, root);
    const pkg = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    versions[app] = pkg.devDependencies?.['@playwright/test'] ?? pkg.dependencies?.['@playwright/test'] ?? null;
  }
  const problems = playwrightProblems({ ci, versions });
  if (problems.length) {
    console.error(`Playwright tag check failed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    const jobs = playwrightJobs(ci);
    console.log(`Playwright images agree: ${jobs.map(({ app, version }) => `${app} v${version}`).join(', ')}.`);
  }
}
