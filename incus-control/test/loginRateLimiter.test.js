import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createLoginRateLimiter } from '../lib/loginRateLimiter.js';
import { makeApp } from './_agent.js';

test('limiter blocks one ip+username after maxPerAccount failures, then recovers after the window', () => {
  let t = 1000;
  const l = createLoginRateLimiter({ maxPerAccount: 3, windowMs: 60000, now: () => t });
  for (let i = 0; i < 3; i++) { assert.equal(l.retryAfterSeconds('1.1.1.1', 'Bob'), 0); l.recordFailure('1.1.1.1', 'Bob'); }
  assert.equal(l.retryAfterSeconds('1.1.1.1', ' bob '), 60); // case/space-insensitive
  assert.equal(l.retryAfterSeconds('1.1.1.1', 'alice'), 0);   // other account unaffected
  assert.equal(l.retryAfterSeconds('2.2.2.2', 'bob'), 0);     // other client unaffected
  t += 60000;
  assert.equal(l.retryAfterSeconds('1.1.1.1', 'bob'), 0);
});

test('limiter blocks an ip spraying many usernames; success clears the account bucket', () => {
  const l = createLoginRateLimiter({ maxPerAccount: 3, maxPerIp: 4 });
  for (const u of ['a', 'b', 'c', 'd']) l.recordFailure('9.9.9.9', u);
  assert.ok(l.retryAfterSeconds('9.9.9.9', 'new-user') > 0);

  const l2 = createLoginRateLimiter({ maxPerAccount: 3 });
  l2.recordFailure('1.1.1.1', 'bob'); l2.recordFailure('1.1.1.1', 'bob');
  l2.recordSuccess('1.1.1.1', 'bob');
  l2.recordFailure('1.1.1.1', 'bob');
  assert.equal(l2.retryAfterSeconds('1.1.1.1', 'bob'), 0);
});

test('limiter stays bounded by maxKeys', () => {
  const l = createLoginRateLimiter({ maxKeys: 10 });
  for (let i = 0; i < 100; i++) l.recordFailure(`10.0.0.${i}`, 'u');
  assert.equal(l.retryAfterSeconds('10.0.0.99', 'u'), 0); // no crash, still functional
});

test('POST /login returns 429 with Retry-After after repeated failures, even for the right password', async () => {
  const { app } = await makeApp();
  for (let i = 0; i < 5; i++) {
    assert.equal((await request(app).post('/login').send({ username: 'admin', password: 'nope' })).status, 401);
  }
  const blocked = await request(app).post('/login').send({ username: 'admin', password: 'pw' });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  // A different account from the same client is still allowed to try
  assert.equal((await request(app).post('/login').send({ username: 'other', password: 'x' })).status, 401);
});

test('a successful login does not count against the limit', async () => {
  const { app } = await makeApp();
  for (let i = 0; i < 8; i++) {
    assert.equal((await request(app).post('/login').send({ username: 'admin', password: 'pw' })).status, 200);
  }
});

test('responses carry security headers and a CSP without inline script', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/healthz');
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('the served HTML pages contain no inline script', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['public/index.html', 'public/monitoring.html']) {
    const html = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, f);
    assert.doesNotMatch(html, /\son(click|change|submit|load)=/i, f);
  }
});
