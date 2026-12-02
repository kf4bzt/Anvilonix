import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { factsProblems } from '../check-site-facts.mjs';

const page = ({ apps = 2, templates = 25, tabs = ['app-0', 'app-1'], extra = '' } = {}) => `
  ${tabs.map((dir) => `<button role="tab"${dir ? ` data-app="${dir}"` : ''}>tab</button>`).join('\n  ')}
  <span class="num" data-count="${apps}" data-fact="apps">0</span>
  <span class="num" data-count="${templates}" data-suffix="+" data-fact="templates">0</span>
  ${extra}`;

const facts = () => ({
  apps: Array.from({ length: 2 }, (_, index) => ({ name: `App ${index}`, dir: `app-${index}` })),
  excluded: { 'app-excluded': 'optional tooling' },
  templates: 25,
});

const check = (overrides = {}) => factsProblems({
  facts: facts(),
  appExists: () => true,
  appRoots: ['app-0', 'app-1', 'app-excluded'],
  templateCount: 25,
  html: page(),
  ...overrides,
});

test('passes when the facts, the page, and the repo agree', () => {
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
  assert.ok(problems[0].includes('apps stat is 3, expected 2'));
});

test('rejects counts and versions restated in the page', () => {
  const problems = check({ html: page({ extra: '<p>25+ built-in templates</p><p>Five apps</p><p>v1.2.3</p>' }) });
  assert.equal(problems.length, 3);
  assert.ok(problems.some((problem) => problem.includes('template count in prose')));
  assert.ok(problems.some((problem) => problem.includes('app count in prose')));
  assert.ok(problems.some((problem) => problem.includes('hardcodes a version')));
});

test('reports a tab with no app entry', () => {
  const problems = check({ html: page({ tabs: ['app-0', 'app-1', 'app-9'] }) });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('tab app-9 has no suite-facts.json app entry'));
});

test('reports an app with no tab', () => {
  const problems = check({ html: page({ tabs: ['app-0'] }) });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('no tab for App 1 (app-1)'));
});

test('reports a tab that names no app', () => {
  const problems = check({ html: page({ tabs: ['app-0', 'app-1', undefined] }) });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('tab has no data-app attribute'));
});

test('reports an app root that is neither listed nor excluded', () => {
  const problems = check({ appRoots: ['app-0', 'app-1', 'app-excluded', 'app-new'] });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('app-new has a package.json but is neither listed in suite-facts.json nor excluded'));
});

test('reports an excluded root without a reason, and a root both listed and excluded', () => {
  const unstated = check({ facts: { ...facts(), excluded: { 'app-excluded': '  ' } } });
  assert.equal(unstated.length, 1);
  assert.ok(unstated[0].includes('excludes app-excluded without a reason'));

  const both = check({ facts: { ...facts(), excluded: { 'app-0': 'also listed', 'app-excluded': 'optional tooling' } } });
  assert.equal(both.length, 1);
  assert.ok(both[0].includes('both lists and excludes app-0'));
});

test('reports a data-fact the facts file cannot answer', () => {
  const problems = check({ html: page({ extra: '<span data-count="1" data-fact="extras">0</span>' }) });
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('data-fact="extras" but suite-facts.json has no such count'));
});
