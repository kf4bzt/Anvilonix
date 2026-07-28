import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

test('resource center actions use delegated handlers for dynamic panels', () => {
  assert.match(appJs, /data-resource-kind=\"\$\{kind\}\"/);
  assert.match(appJs, /#operations-center'\)\?\.addEventListener\('click'/);
  assert.match(appJs, /closest\('#center-create-resource'\)/);
  assert.match(appJs, /newCenterResource\(createButton\.dataset\.resourceKind \|\| activeCenter\)/);
});

test('all resource centers receive explicit singular action labels', () => {
  assert.match(appJs, /kind === 'storage' \? 'pool' : kind === 'networks' \? 'network' : 'profile'/);
  assert.match(appJs, /type=\"button\" id=\"center-create-resource\"/);
});
