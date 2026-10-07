import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('New Instance dialog has a Load-from-template dropdown', () => {
  assert.match(html, /id="c-template"/);
  assert.match(js, /async function applyTemplate/);
  assert.match(js, /\/api\/templates/);
});

test('applyTemplate applies profiles/network/target best-effort (existence-checked against the live DOM), not unconditionally', () => {
  assert.match(js, /\.includes\(checkbox\.value\)|profiles \|\| \[\]\)\.includes/);
  assert.match(js, /c-network.*option|querySelectorAll\('#c-network option'\)/s);
});

test('applyTemplate restores ports via the existing portRow() builder, not a new port-rendering path', () => {
  assert.match(js, /portRow\(\)/);
});

test('Save-as-template button exists and posts the current form as a template spec', () => {
  assert.match(html, /id="c-save-template"/);
  assert.match(js, /\/api\/templates.*POST|POST.*\/api\/templates/);
});

test('Manage-templates dialog exists with rename/delete actions', () => {
  assert.match(html, /id="templates-dialog"/);
  assert.match(html, /id="manage-templates"/);
  assert.match(js, /PUT.*\/api\/templates\/|api\('PUT', `\/api\/templates/);
  assert.match(js, /DELETE.*\/api\/templates\/|api\('DELETE', `\/api\/templates/);
});

test('instance drawer has a Save-as-template button that derives a spec from the running instance', () => {
  assert.match(html, /id="drawer-save-template"/);
  assert.match(js, /template-spec/);
  assert.match(js, /async function saveAsTemplate/);
});

test('the New Instance dialog\'s own Save-as-template handler reuses saveAsTemplate, not a separate inline flow', () => {
  assert.match(js, /saveAsTemplate\(spec\)/);
});

test('applyTemplate restores ports unconditionally, not just for OCI-sourced templates', () => {
  const fn = js.slice(js.indexOf('async function applyTemplate'), js.indexOf('async function applyTemplate') + js.slice(js.indexOf('async function applyTemplate')).indexOf('\n}\n') + 3);
  // The OCI-only branch (image/registry/type for protocol === 'oci') must NOT contain the port-restoration loop.
  const ociBranchStart = fn.indexOf("spec.protocol === 'oci'");
  const ociBranchEnd = fn.indexOf('} else {', ociBranchStart);
  const ociBranch = fn.slice(ociBranchStart, ociBranchEnd);
  assert.doesNotMatch(ociBranch, /portRow\(\)/, 'port restoration must not be gated inside the OCI-only branch');
  // The unconditional restoration must exist, guarded only by spec.ports.length, and run after applySourceMode().
  const applySourceModeIdx = fn.indexOf('applySourceMode();');
  const portsGuardIdx = fn.indexOf("(spec.ports || []).length > 0", applySourceModeIdx);
  assert.ok(applySourceModeIdx !== -1, 'applyTemplate must call applySourceMode()');
  assert.ok(portsGuardIdx !== -1 && portsGuardIdx > applySourceModeIdx, 'port restoration must run unconditionally after applySourceMode()');
  const afterGuard = fn.slice(portsGuardIdx);
  assert.match(afterGuard, /portRow\(\)/);
});

test('applyTemplate makes the ports section visible when a non-OCI template has ports', () => {
  const fn = js.slice(js.indexOf('async function applyTemplate'), js.indexOf('async function applyTemplate') + js.slice(js.indexOf('async function applyTemplate')).indexOf('\n}\n') + 3);
  const portsGuardIdx = fn.indexOf("(spec.ports || []).length > 0");
  const afterGuard = fn.slice(portsGuardIdx);
  assert.match(afterGuard, /c-ports-section['"]\)\.classList\.remove\(['"]hidden['"]\)/);
});

test('collectCreateFields sends ports for non-OCI launches (fingerprint/plain-image), not only OCI', () => {
  const start = js.indexOf('function collectCreateFields()');
  const body = js.slice(start, start + 1800);
  const ociElseIfIdx = body.indexOf("$('#c-source').value === 'oci'");
  assert.ok(ociElseIfIdx !== -1);
  const ociBranchEnd = body.indexOf('} else {', ociElseIfIdx);
  const ociBranch = body.slice(ociElseIfIdx, ociBranchEnd);
  assert.doesNotMatch(ociBranch, /body\.ports\s*=\s*collectPorts\(\)/, 'ports collection must not be confined to the OCI branch');
  // Must be collected unconditionally after the image-source if/else chain.
  const chainEnd = body.indexOf("body.image = $('#c-image').value.trim();\n  }");
  const afterChain = body.slice(chainEnd);
  assert.match(afterChain, /collectPorts\(\)/);
});
