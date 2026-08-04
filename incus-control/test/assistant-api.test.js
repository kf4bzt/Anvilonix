import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/assistant/status reflects whether an API key is configured', async () => {
  const off = await makeApp({ assistant: { enabled: false, explainText: async () => 'unused' } });
  const adOff = await loggedInAgent(off.app);
  assert.deepEqual((await adOff.get('/api/assistant/status')).body, { enabled: false });

  const on = await makeApp({ assistant: { enabled: true, explainText: async () => 'unused' } });
  const adOn = await loggedInAgent(on.app);
  assert.deepEqual((await adOn.get('/api/assistant/status')).body, { enabled: true });
});

test('POST /api/assistant/explain returns 501 when unconfigured, and the explanation when configured', async () => {
  const off = await makeApp({ assistant: { enabled: false, explainText: async () => 'unused' } });
  const adOff = await loggedInAgent(off.app);
  assert.equal((await adOff.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' })).status, 501);

  const explainText = async ({ text, kind }) => `explained(sk-test/${kind}): ${text}`;
  const on = await makeApp({ assistant: { enabled: true, explainText } });
  const adOn = await loggedInAgent(on.app);
  const res = await adOn.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' });
  assert.equal(res.status, 200);
  assert.equal(res.body.explanation, 'explained(sk-test/log): log line');
});

test('POST /api/assistant/explain rejects empty text and truncates oversized text to its tail before calling explainText', async () => {
  let capturedText = null;
  const explainText = async ({ text }) => { capturedText = text; return 'ok'; };
  const { app } = await makeApp({ assistant: { enabled: true, explainText } });
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post('/api/assistant/explain').send({ text: '', kind: 'log' })).status, 400);

  const marker = 'END-OF-LOG-MARKER';
  const oversized = 'x'.repeat(20000) + marker;
  const res = await ad.post('/api/assistant/explain').send({ text: oversized, kind: 'log' });
  assert.equal(capturedText.length, 12000);
  assert.ok(capturedText.endsWith(marker), 'truncation should keep the tail of the input, not the head');
  assert.equal(res.body.truncated, true);

  const normalRes = await ad.post('/api/assistant/explain').send({ text: 'short log line', kind: 'log' });
  assert.ok(!normalRes.body.truncated);
});

test('any authenticated role can use the assistant endpoints (not operator/admin-gated)', async () => {
  const explainText = async () => 'ok';
  const { app } = await makeApp({ assistant: { enabled: true, explainText }, users: [{ username: 'val', role: 'viewer' }] });
  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.get('/api/assistant/status')).status, 200);
  assert.equal((await val.post('/api/assistant/explain').send({ text: 'x', kind: 'log' })).status, 200);
});
