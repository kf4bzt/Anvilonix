import { test } from 'node:test';
import assert from 'node:assert/strict';
import { incusArchToSimplestreams } from '../lib/archMap.js';

test('maps known Incus arches to simplestreams names; passes unknown through', () => {
  assert.equal(incusArchToSimplestreams('x86_64'), 'amd64');
  assert.equal(incusArchToSimplestreams('aarch64'), 'arm64');
  assert.equal(incusArchToSimplestreams('ppc64le'), 'ppc64el');
  assert.equal(incusArchToSimplestreams('s390x'), 's390x');
  assert.equal(incusArchToSimplestreams('what'), 'what');
  assert.equal(incusArchToSimplestreams(''), '');
});
