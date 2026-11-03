import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import request from 'supertest';
import {createApp} from '../app.js';

integration('healthz reports the version in package.json', async () => {
  const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const app = createApp({sessionSecret: 'a'.repeat(48), controlUrl: 'https://control.test', apps: {}});
  const r = await request(app).get('/healthz').expect(200);
  assert.deepEqual(r.body, {ok: true, app: 'anvilonix-dashboard', version});
});
