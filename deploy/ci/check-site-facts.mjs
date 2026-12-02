// The overview page's counts live in anvilonix-site/public/suite-facts.json. This
// check keeps that file honest and keeps the page tied to it: every listed app
// exists and has a matching tab, every suite app root is either listed or
// explicitly excluded, every data-fact resolves to a real count, and no count or
// version is restated in the page's own text.
// Usage: node deploy/ci/check-site-facts.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { builtinTemplates } from '../../anvilonix-deploy/lib/templates.js';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// Reads the fallback count rendered into the element carrying data-fact="…".
const countFor = (html, fact) => {
  const element = html.match(new RegExp(`<[^>]+data-fact="${fact}"[^>]*>`))?.[0];
  return element ? Number(element.match(/data-count="(\d+)"/)?.[1]) : null;
};

// Each tab names its suite-facts app through data-app; null marks a tab without one.
const tabsIn = (html) => [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)]
  .map((match) => match[0].match(/data-app="([^"]+)"/)?.[1] ?? null);

const factsUsedIn = (html) => [...new Set([...html.matchAll(/data-fact="([^"]+)"/g)].map((match) => match[1]))];

export function factsProblems({ facts, appExists, appRoots, templateCount, html }) {
  const problems = [];
  const apps = Array.isArray(facts.apps) ? facts.apps : [];
  const excluded = facts.excluded && typeof facts.excluded === 'object' && !Array.isArray(facts.excluded) ? facts.excluded : {};

  if (apps.length === 0) problems.push('suite-facts.json needs a non-empty apps array');
  if (!Number.isInteger(facts.templates) || facts.templates <= 0) problems.push('suite-facts.json needs a positive templates count');

  for (const app of apps) {
    if (!app.dir || !appExists(app.dir)) problems.push(`${app.name || '(unnamed app)'}: ${app.dir || '(no dir)'}/package.json does not exist`);
  }

  // The tabs and the facts list must describe the same suite, in both directions.
  const tabs = tabsIn(html);
  if (tabs.includes(null)) problems.push('a suite tab has no data-app attribute; point it at its suite-facts.json app');
  for (const app of apps) {
    if (!tabs.includes(app.dir)) problems.push(`no tab for ${app.name || app.dir} (${app.dir})`);
  }
  for (const dir of tabs) {
    if (dir && !apps.some((app) => app.dir === dir)) problems.push(`tab ${dir} has no suite-facts.json app entry`);
  }

  // Every app root is accounted for: listed, or excluded with a stated reason.
  for (const dir of appRoots) {
    if (!apps.some((app) => app.dir === dir) && !(dir in excluded)) problems.push(`${dir} has a package.json but is neither listed in suite-facts.json nor excluded`);
  }
  for (const [dir, reason] of Object.entries(excluded)) {
    if (!appRoots.includes(dir)) problems.push(`suite-facts.json excludes ${dir}, which is not an app root`);
    if (apps.some((app) => app.dir === dir)) problems.push(`suite-facts.json both lists and excludes ${dir}`);
    if (typeof reason !== 'string' || reason.trim() === '') problems.push(`suite-facts.json excludes ${dir} without a reason`);
  }

  // Every data-fact on the page must resolve to a count in the facts file.
  const factValues = { apps: apps.length, templates: facts.templates };
  for (const key of factsUsedIn(html)) {
    if (typeof factValues[key] !== 'number') problems.push(`the page uses data-fact="${key}" but suite-facts.json has no such count`);
  }

  if (facts.templates !== templateCount) problems.push(`suite-facts.json says ${facts.templates} templates but Deploy ships ${templateCount}`);
  const pageApps = countFor(html, 'apps');
  const pageTemplates = countFor(html, 'templates');
  if (pageApps !== apps.length) problems.push(`the page's apps stat is ${pageApps}, expected ${apps.length}`);
  if (pageTemplates !== facts.templates) problems.push(`the page's templates stat is ${pageTemplates}, expected ${facts.templates}`);

  if (/\d+\+?\s+(?:built-in |curated )?templates\b/i.test(html)) problems.push('the page restates a template count in prose; the data-fact stat is the single source');
  if (/\b(?:five|5)\s+apps\b/i.test(html)) problems.push('the page restates the app count in prose; the data-fact stat is the single source');
  if (/\bv?\d+\.\d+\.\d+\b/.test(html)) problems.push('the page hardcodes a version; the footer reads it from build-info.json');

  return problems;
}

// Suite apps live in incus-control/ and anvilonix-*/. homepage-bookmarks and
// ansible-incus are separate projects even though they also carry a package.json.
const suiteRoots = () => readdirSync(new URL('../../', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && (entry.name === 'incus-control' || entry.name.startsWith('anvilonix-')))
  .filter((entry) => existsSync(new URL(`${entry.name}/package.json`, root)))
  .map((entry) => entry.name);

if (import.meta.url === `file://${process.argv[1]}`) {
  const facts = JSON.parse(read('anvilonix-site/public/suite-facts.json'));
  const html = read('anvilonix-site/public/index.html');
  const problems = factsProblems({
    facts,
    appExists: (dir) => existsSync(new URL(`${dir}/package.json`, root)),
    appRoots: suiteRoots(),
    templateCount: builtinTemplates.length,
    html,
  });
  if (problems.length) {
    console.error(`Site facts check failed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Site facts agree: ${facts.apps.length} apps, ${facts.templates} templates, ${tabsIn(html).length} tabs.`);
  }
}
