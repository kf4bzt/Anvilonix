import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp } from './_agent.js';

test('serves the SPA shell at /', async () => {
  const { app } = await makeApp();
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /Incus Control/);
});
