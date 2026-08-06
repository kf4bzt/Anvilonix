import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instanceCategory } from '../lib/instanceCategory.js';

test('virtual-machine type classifies as vm regardless of config', () => {
  assert.equal(instanceCategory({ type: 'virtual-machine', config: {} }), 'vm');
  assert.equal(instanceCategory({ type: 'virtual-machine' }), 'vm');
});

test('a container with config["image.type"] === "oci" classifies as oci', () => {
  assert.equal(instanceCategory({ type: 'container', config: { 'image.type': 'oci' } }), 'oci');
});

test('a container with any other or missing image.type classifies as container', () => {
  assert.equal(instanceCategory({ type: 'container', config: { 'image.type': 'squashfs' } }), 'container');
  assert.equal(instanceCategory({ type: 'container', config: {} }), 'container');
  assert.equal(instanceCategory({ type: 'container' }), 'container');
});

test('missing or unrecognized type/config falls back to container, not a throw', () => {
  assert.equal(instanceCategory({}), 'container');
  assert.equal(instanceCategory(null), 'container');
});
