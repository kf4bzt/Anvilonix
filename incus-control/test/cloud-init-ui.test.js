import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('all three cloud-init field sets exist in the markup (Create Instance, Profile editor, instance Config)', () => {
  for (const prefix of ['c-ci', 'prof-ed-ci', 'cfg-ci']) {
    assert.match(html, new RegExp(`id="${prefix}-userdata"`));
    assert.match(html, new RegExp(`id="${prefix}-vendordata"`));
    assert.match(html, new RegExp(`id="${prefix}-networkconfig"`));
  }
});

test('the instance Config dialog carries an explicit warning that cloud-init only applies on first boot', () => {
  const start = html.indexOf('id="config-dialog"');
  const end = html.indexOf('</dialog>', start);
  const section = html.slice(start, end);
  assert.match(section, /cloud-init.*first boot/is);
  assert.match(section, /no effect/i);
});

test('the Create Instance and Profile editor cloud-init notes do NOT read as a warning about an existing instance (they\'re for something not created yet)', () => {
  const createStart = html.indexOf('id="create-dialog"');
  const createEnd = html.indexOf('</dialog>', createStart);
  const createSection = html.slice(createStart, createEnd);
  assert.doesNotMatch(createSection, /has already started before/);

  const profStart = html.indexOf('id="profile-editor-dialog"');
  const profEnd = html.indexOf('</dialog>', profStart);
  const profSection = html.slice(profStart, profEnd);
  assert.doesNotMatch(profSection, /has already started before/);
});

test('each cloud-init block offers the same snippet buttons, wired via data-ci-target/data-ci-snippet to the right textarea', () => {
  for (const prefix of ['c-ci', 'prof-ed-ci', 'cfg-ci']) {
    for (const snippet of ['ssh-key', 'packages', 'user', 'runcmd', 'hostname']) {
      assert.match(html, new RegExp(`data-ci-target="${prefix}-userdata" data-ci-snippet="${snippet}"`));
    }
  }
});

test('snippet buttons are type="button", not submit — clicking one must not submit the Create Instance form', () => {
  const start = html.indexOf('id="create-dialog"');
  const end = html.indexOf('</dialog>', start);
  const section = html.slice(start, end);
  const buttonTags = section.match(/<button[^>]*data-ci-snippet[^>]*>/g) || [];
  assert.ok(buttonTags.length > 0, 'expected at least one snippet button in the create dialog');
  for (const tag of buttonTags) assert.match(tag, /type="button"/);
});

test('CLOUD_INIT_SNIPPETS covers all five buttons and is wired via a single delegated click handler', () => {
  assert.match(js, /const CLOUD_INIT_SNIPPETS = \{/);
  for (const key of ['packages', 'user', 'runcmd', 'hostname']) assert.match(js, new RegExp(`\\b${key}: ['"]`));
  assert.match(js, /'ssh-key': '/);
  assert.match(js, /document\.addEventListener\('click', \(e\) => \{\s*\n\s*const btn = e\.target\.closest\?\.\('\[data-ci-snippet\]'\);/);
});

test('the "Create a user" snippet sets a password via the hashed passwd field + lock_passwd: false, never a plaintext password', () => {
  const start = js.indexOf('const CLOUD_INIT_SNIPPETS = {');
  const end = js.indexOf('};', start);
  const snippetsSrc = js.slice(start, end);
  assert.match(snippetsSrc, /passwd: replace-with-a-password-hash-from-mkpasswd/);
  assert.match(snippetsSrc, /lock_passwd: false/);
  assert.match(snippetsSrc, /mkpasswd --method=SHA-512 --rounds=4096/);
  assert.doesNotMatch(snippetsSrc, /plain_text_passwd/);
  assert.doesNotMatch(snippetsSrc, /chpasswd/);
});

test('an empty user-data field gets a #cloud-config header inserted; a non-empty one gets the snippet appended, not overwritten', () => {
  const start = js.indexOf("document.addEventListener('click', (e) => {\n    const btn = e.target.closest?.('[data-ci-snippet]');");
  const end = js.indexOf('});', start) + 3;
  const fn = js.slice(start, end);
  assert.match(fn, /current\.trim\(\) \? `\$\{current\.replace\(\/\\n\*\$\/, ''\)\}\\n\\n\$\{snippet\}\\n` : `#cloud-config\\n\$\{snippet\}\\n`/);
});

test('the Create Instance dialog wires cloudInit* fields into collectCreateFields, so both submit and Save-as-template send them', () => {
  const start = js.indexOf('function collectCreateFields()');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /cloudInitUserData: \$\('#c-ci-userdata'\)\.value\.trim\(\) \|\| undefined/);
  assert.match(fn, /cloudInitVendorData: \$\('#c-ci-vendordata'\)\.value\.trim\(\) \|\| undefined/);
  assert.match(fn, /cloudInitNetworkConfig: \$\('#c-ci-networkconfig'\)\.value\.trim\(\) \|\| undefined/);
});

test('applyTemplate restores cloud-init fields, so a saved template round-trips them', () => {
  const start = js.indexOf('async function applyTemplate(spec)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /\$\('#c-ci-userdata'\)\.value = spec\.cloudInitUserData \|\| '';/);
});

test('the Profile editor populates and saves cloud-init fields from cloud-init.* config keys', () => {
  const openStart = js.indexOf('async function openProfileEditor');
  const openEnd = js.indexOf('\n}', openStart);
  const openFn = js.slice(openStart, openEnd);
  assert.match(openFn, /\$\('#prof-ed-ci-userdata'\)\.value = cfg\['cloud-init\.user-data'\] \|\| '';/);

  const saveStart = js.indexOf('async function saveProfile()');
  const saveEnd = js.indexOf('\n}', saveStart);
  const saveFn = js.slice(saveStart, saveEnd);
  assert.match(saveFn, /cloudInitUserData: \$\('#prof-ed-ci-userdata'\)\.value/);
});

test('the instance Config dialog populates cloud-init fields from the live instance and includes them on save', () => {
  const openStart = js.indexOf('async function openConfig(name)');
  const openEnd = js.indexOf('\nasync function loadConfig', openStart);
  const openFn = js.slice(openStart, openEnd);
  assert.match(openFn, /\$\('#cfg-ci-userdata'\)\.value = cfg\['cloud-init\.user-data'\] \|\| '';/);

  const saveStart = js.indexOf('async function saveConfig()');
  const saveEnd = js.indexOf('\n}', saveStart);
  const saveFn = js.slice(saveStart, saveEnd);
  assert.match(saveFn, /cloudInitUserData: \$\('#cfg-ci-userdata'\)\.value\.trim\(\)/);
});

test('CFG_CURATED (the Config dialog\'s advanced-table filter) excludes the three cloud-init keys, so they never show up twice', () => {
  assert.match(js, /const CFG_CURATED = \['limits\.cpu', 'limits\.memory', 'cloud-init\.user-data', 'cloud-init\.vendor-data', 'cloud-init\.network-config'\];/);
});

test('cloud-init textareas are styled full-width and monospace via the shared .cloud-init-block CSS', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.cloud-init-block textarea\{width:100%/);
});
