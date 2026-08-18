import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Milestone One confidence UI is present and explainable', async () => {
  const [html, app, manifesto] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../MANIFESTO.md', import.meta.url), 'utf8'),
  ]);
  assert.match(html, /Infrastructure Confidence/);
  assert.match(html, /Why this score\?/);
  assert.match(html, /id="confidence-placement-risk"/);
  assert.match(app, /\/dashboard-snapshot/);
  assert.match(app, /confidenceData = state\.confidence/);
  assert.match(app, /confidenceByInstance\.set\(item\.name, item\.confidence\)/);
  assert.match(app, /potentialGain/);
  assert.match(app, /placementRisk/);
  assert.match(manifesto, /Confidence is earned/);
  assert.match(manifesto, /Confidence is the product/);
});
