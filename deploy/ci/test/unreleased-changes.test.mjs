import test from 'node:test';
import assert from 'node:assert/strict';
import { shipped, unreleased } from '../unreleased-changes.mjs';

test('only files shipped in the image count', () => {
  for (const f of ['anvilonix-deploy/server.js', 'anvilonix-deploy/public/app.js', 'anvilonix-deploy/Dockerfile', 'anvilonix-deploy/package-lock.json']) assert.equal(shipped(f, 'anvilonix-deploy'), true, f);
  for (const f of ['anvilonix-deploy/README.md', 'anvilonix-deploy/docs/x.md', 'anvilonix-deploy/test/smoke.test.js', 'anvilonix-dashboard/browser-tests/a.spec.mjs', 'anvilonix-deploy/.env.example', 'anvilonix-deploy/docker-compose.yml', 'anvilonix-deploy/docker-compose.build.yml', 'incus-control/eslint.config.js', 'anvilonix-other/server.js']) assert.equal(shipped(f, f.startsWith('anvilonix-dashboard') ? 'anvilonix-dashboard' : f.startsWith('incus') ? 'incus-control' : 'anvilonix-deploy'), false, f);
});

test('stale only when shipped changes wait longer than the limit', () => {
  const now = Date.UTC(2026, 10, 20), day = 86400000;
  const commits = [
    { hash: 'b', date: now - 2 * day, subject: 'docs', files: ['anvilonix-deploy/README.md'] },
    { hash: 'a', date: now - 9 * day, subject: 'feat', files: ['anvilonix-deploy/server.js', 'anvilonix-deploy/README.md'] },
  ];
  const r = unreleased('anvilonix-deploy', commits, { now, maxAgeDays: 7 });
  assert.deepEqual(r.commits.map((c) => c.hash), ['a']);
  assert.equal(r.stale, true);
  assert.equal(unreleased('anvilonix-deploy', commits, { now, maxAgeDays: 10 }).stale, false);
  assert.equal(unreleased('anvilonix-deploy', [commits[0]], { now }).commits.length, 0);
  assert.equal(unreleased('anvilonix-deploy', [], { now }).stale, false);
});
