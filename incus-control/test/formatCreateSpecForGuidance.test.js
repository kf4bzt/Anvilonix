import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = src.indexOf('function formatCreateSpecForGuidance');
if (start === -1) throw new Error('formatCreateSpecForGuidance not found in public/app.js — has it been renamed or moved?');
const end = src.indexOf('\n}\n', start) + 3;
const fnSource = src.slice(start, end);
const formatCreateSpecForGuidance = vm.runInNewContext(`${fnSource}\nformatCreateSpecForGuidance;`);

test('includes every present field in a readable, labeled multi-line summary', () => {
  const spec = { type: 'virtual-machine', image: 'debian/12', cpu: '2', memory: '2GiB', disk: '20GiB', profiles: ['default', 'gpu'], network: 'br0', ports: [{ host: 8080, container: 80, protocol: 'tcp' }], target: 'node-2' };
  const text = formatCreateSpecForGuidance(spec, 'my-vm');
  assert.match(text, /my-vm/);
  assert.match(text, /virtual-machine/);
  assert.match(text, /debian\/12/);
  assert.match(text, /2GiB/);
  assert.match(text, /20GiB/);
  assert.match(text, /default, gpu/);
  assert.match(text, /br0/);
  assert.match(text, /8080/);
  assert.match(text, /node-2/);
});

test('omits fields that are absent rather than printing "undefined"', () => {
  const spec = { type: 'container', image: 'alpine' };
  const text = formatCreateSpecForGuidance(spec, '');
  assert.doesNotMatch(text, /undefined/);
  assert.match(text, /alpine/);
  assert.match(text, /container/);
});
