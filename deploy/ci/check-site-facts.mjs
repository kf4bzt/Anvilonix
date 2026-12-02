// The overview page's counts live in anvilonix-site/public/suite-facts.json. This
// check keeps that file honest (every listed app exists, the template count matches
// what Deploy really ships) and keeps the page from restating counts or a version
// in its own text, where they could drift silently.
// Usage: node deploy/ci/check-site-facts.mjs
import { existsSync, readFileSync } from 'node:fs';

import { builtinTemplates } from '../../anvilonix-deploy/lib/templates.js';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// Reads the fallback count rendered into the element carrying data-fact="…".
const countFor = (html, fact) => {
  const element = html.match(new RegExp(`<[^>]+data-fact="${fact}"[^>]*>`))?.[0];
  return element ? Number(element.match(/data-count="(\d+)"/)?.[1]) : null;
};

export function factsProblems({ facts, appExists, templateCount, html }) {
  const problems = [];
  if (!Array.isArray(facts.apps) || facts.apps.length === 0) problems.push('suite-facts.json needs a non-empty apps array');
  if (!Number.isInteger(facts.templates) || facts.templates <= 0) problems.push('suite-facts.json needs a positive templates count');

  for (const app of facts.apps || []) {
    if (!app.dir || !appExists(app.dir)) problems.push(`${app.name || '(unnamed app)'}: ${app.dir || '(no dir)'}/package.json does not exist`);
  }

  if (facts.templates !== templateCount) problems.push(`suite-facts.json says ${facts.templates} templates but Deploy ships ${templateCount}`);
  const pageApps = countFor(html, 'apps');
  const pageTemplates = countFor(html, 'templates');
  if (Array.isArray(facts.apps) && pageApps !== facts.apps.length) problems.push(`the page's apps stat is ${pageApps}, expected ${facts.apps.length}`);
  if (pageTemplates !== facts.templates) problems.push(`the page's templates stat is ${pageTemplates}, expected ${facts.templates}`);

  if (/\d+\+?\s+(?:built-in |curated )?templates\b/i.test(html)) problems.push('the page restates a template count in prose; the data-fact stat is the single source');
  if (/\b(?:five|5)\s+apps\b/i.test(html)) problems.push('the page restates the app count in prose; the data-fact stat is the single source');
  if (/\bv?\d+\.\d+\.\d+\b/.test(html)) problems.push('the page hardcodes a version; the footer reads it from build-info.json');

  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const facts = JSON.parse(read('anvilonix-site/public/suite-facts.json'));
  const problems = factsProblems({
    facts,
    appExists: (dir) => existsSync(new URL(`${dir}/package.json`, root)),
    templateCount: builtinTemplates.length,
    html: read('anvilonix-site/public/index.html'),
  });
  if (problems.length) {
    console.error(`Site facts check failed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Site facts agree: ${facts.apps.length} apps, ${facts.templates} templates.`);
  }
}
