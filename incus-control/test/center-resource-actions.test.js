import test from 'node:test';
import assert from 'node:assert/strict';
import { readAppSource } from './_appSource.js';

const appJs = await readAppSource();

test('resource center actions use delegated handlers for dynamic panels', () => {
  assert.match(appJs, /data-resource-kind="\$\{kind\}"/);
  assert.match(appJs, /#operations-center'\)\?\.addEventListener\('click'/);
  assert.match(appJs, /closest\('#center-create-resource'\)/);
  assert.match(appJs, /newCenterResource\(createButton\.dataset\.resourceKind \|\| appState\.activeCenter\)/);
});

test('all resource centers receive explicit singular action labels', () => {
  assert.match(appJs, /kind === 'storage' \? 'pool' : kind === 'networks' \? 'network' : 'profile'/);
  assert.match(appJs, /type="button" id="center-create-resource"/);
});
