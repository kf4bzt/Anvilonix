import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { playwrightJobs, playwrightProblems } from '../check-playwright-tag.mjs';

const job = (name, app, version) => `${name}:
  stage: test
  image: mcr.microsoft.com/playwright:v${version}-noble
  variables: {APP: ${app}}
`;

const check = (ci, versions = { 'anvilonix-site': '1.64.1' }) => playwrightProblems({ ci, versions });

test('passes when every browser job matches its app pin', () => {
  assert.deepEqual(check(job('browser:anvilonix-site', 'anvilonix-site', '1.64.1')), []);
});

test('reads the APP and version out of each job', () => {
  assert.deepEqual(playwrightJobs(job('browser:anvilonix-site', 'anvilonix-site', '1.64.1')), [
    { job: 'browser:anvilonix-site', app: 'anvilonix-site', version: '1.64.1' },
  ]);
});

test('reports an image that drifted from the app pin', () => {
  const problems = check(job('browser:anvilonix-site', 'anvilonix-site', '1.65.0'));
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('image v1.65.0 does not match anvilonix-site/package.json @playwright/test 1.64.1'));
});

test('reports a Playwright image with no APP to compare against', () => {
  const problems = check('browser:\n  image: mcr.microsoft.com/playwright:v1.64.1-noble\n');
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('has no APP variable'));
});

test('reports an app without a Playwright pin', () => {
  const problems = check(job('browser:anvilonix-site', 'anvilonix-site', '1.64.1'), {});
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('does not pin @playwright/test'));
});

test('reports a pipeline with no Playwright image at all', () => {
  const problems = check('test:\n  stage: test\n');
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes('no Playwright image found'));
});
