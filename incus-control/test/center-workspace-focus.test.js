import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readAppSource } from './_appSource.js';

const appJs = await readAppSource();
const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

test('operational Centers use an isolated workspace mode', () => {
  assert.match(appJs, /main\.classList\.add\('center-mode'\)/);
  assert.match(appJs, /main\.classList\.remove\([^)]*'center-mode'[^)]*\)/);
  assert.match(css, /main\.center-mode > :not\(#operations-center\)/);
  assert.match(css, /main\.center-mode > #operations-center/);
});

test('Image Center does not render the Instances management table', () => {
  const start = appJs.indexOf('async function loadImageCenter');
  const end = appJs.indexOf('async function loadHealthCenter');
  const imageCenter = appJs.slice(start, end);
  assert.doesNotMatch(imageCenter, /instances-table|instances-tbody|Running machines/i);
});
