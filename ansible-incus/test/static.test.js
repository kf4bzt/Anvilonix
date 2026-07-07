import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../server.js';

test('GET / returns 200 with login container markup', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.ok(res.text.includes('id="login"'), 'body should contain id="login"');
});

test('GET /styles.css returns 200 with CSS content-type', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/styles.css');
  assert.equal(res.status, 200);
  assert.ok(res.headers['content-type'].includes('text/css'), 'content-type should be CSS');
});

test('GET /vendor/codemirror/codemirror.min.js returns 200', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/vendor/codemirror/codemirror.min.js');
  assert.equal(res.status, 200);
});

test('GET /api/config (no session) still returns 401', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/api/config');
  assert.equal(res.status, 401);
});

test('GET / includes adhoc and run controls', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="adhoc"/);
  assert.match(res.text, /id="run"/);
  assert.match(res.text, /id="console"/);
});

test('GET / includes the inventory tab and adhoc datalist', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="inventory"/);
  assert.match(res.text, /id="ahPatternList"/);
  assert.match(res.text, /id="invHostsTable"/);
});

test('GET / includes the schedules tab and notifications settings', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /data-view="schedules"/);
  assert.match(res.text, /id="scTable"/);
  assert.match(res.text, /id="ntUrl"/);
});

test('GET / includes the lint button and vault bar', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /id="lint"/);
  assert.match(res.text, /id="vaultBar"/);
  assert.match(res.text, /id="vaultDecrypt"/);
});

test('GET / includes the corner brand logo', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /id="brandLogo"/);
});

test('GET / includes the username field and users panel', async () => {
  const app = createApp({ configPath: 'config.example.json' });
  const res = await request(app).get('/');
  assert.match(res.text, /id="loginUser"/);
  assert.match(res.text, /id="usersPanel"/);
  assert.match(res.text, /id="cpSave"/);
});
