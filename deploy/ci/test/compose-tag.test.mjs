import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { composeTag, versionDrift } from '../check-compose-tag.mjs';

const root = new URL('../../../', import.meta.url);
const siteLine = '      image: ${IMAGE_REGISTRY:-registry.timsseclab.com/kf4bzt/homelab}/anvilonix-site:${IMAGE_TAG:-0.1.3}';

test('reads the default tag for the app image', () => {
  assert.equal(composeTag(siteLine, 'anvilonix-site'), '0.1.3');
});

test('ignores other apps and their tag variables in the same file', () => {
  const compose = [
    siteLine,
    '      image: ${IMAGE_REGISTRY:-x}/anvilonix-gateway:${IMAGE_TAG:-0.1.0}',
    '      image: ${IMAGE_REGISTRY:-x}/anvilonix-gateway-access:${ACCESS_IMAGE_TAG:-0.1.0}',
  ].join('\n');
  assert.equal(composeTag(compose, 'anvilonix-site'), '0.1.3');
  assert.equal(composeTag(compose, 'anvilonix-gateway'), '0.1.0');
});

test('reports drift and a missing pin', () => {
  const drift = versionDrift('0.1.4', '0.1.3', 'anvilonix-site');
  assert.ok(drift.includes('defaults to anvilonix-site:0.1.3'));
  assert.ok(drift.includes('package.json is 0.1.4'));

  const missing = versionDrift('0.1.3', null, 'anvilonix-site');
  assert.ok(missing.includes('no anvilonix-site image with an IMAGE_TAG default'));

  assert.equal(versionDrift('0.1.3', '0.1.3', 'anvilonix-site'), null);
});

test('the real site compose tag matches package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('anvilonix-site/package.json', root), 'utf8'));
  const compose = readFileSync(new URL('anvilonix-site/docker-compose.yml', root), 'utf8');
  assert.equal(versionDrift(pkg.version, composeTag(compose, 'anvilonix-site')), null);
});
