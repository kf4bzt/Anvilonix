import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { factsProblems } from '../check-site-facts.mjs';

const page = ({ apps = 2, templates = 25, extra = '' } = {}) => `
  <span class="num" data-count="${apps}" data-fact="apps">0</span>
  <span class="num" data-count="${templates}" data-suffix="+" data-fact="templates">0</span>
  ${extra}`;

const facts = (count = 2) => ({
  apps: Array.from({ length: count }, (_, index) => ({ name: `App ${index}`, dir: `app-${index}` })),
  templates: 25,
});

const check = (overrides = {}) => factsProblems({
  facts: facts(),
  appExists: () => true,
  templateCount: 25,
  html: page(),
  ...overrides,
});

test('passes when the facts, the repo, and the page agree', () => {
  assert.deepEqual(check(), []);
});

test('reports a template count that Deploy no longer ships', () => {
  const problems = check({ templateCount: 26 });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('25 templates but Deploy ships 26'));
});

test('reports a listed app that does not exist', () => {
  const problems = check({ appExists: (dir) => dir !== 'app-1' });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('app-1/package.json does not exist'));
});

test('reports a page fallback that disagrees with the facts', () => {
  const problems = check({ html: page({ apps: 3 }) });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes("apps stat is 3, expected 2"));
});

test('rejects counts and versions restated in the page', () => {
  const problems = check({ html: page({ extra: '<p>25+ built-in templates</p><p>Five apps</p><p>v1.2.3</p>' }) });
  assert.equal(problems.length, 3);
  assert.ok(problems.some((problem) => problem.includes('template count in prose')));
  assert.ok(problems.some((problem) => problem.includes('app count in prose')));
  assert.ok(problems.some((problem) => problem.includes('hardcodes a version')));
});
