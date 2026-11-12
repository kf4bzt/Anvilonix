import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = async path => readFile(new URL(path, import.meta.url), 'utf8');
const html = await source('../public/index.html');
const css = await source('../public/ui/topology.css');
const topology = await source('../public/ui/topology.js');
const nav = await source('../public/ui/nav.js');

test('topology is a hidden workspace inside main rather than a global dialog', () => {
  const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
  assert.match(main, /<section id="topology-view" class="hidden"/);
  assert.doesNotMatch(html, /id="topo-dialog"/);
  assert.match(css, /#topology-view\s*\{[^}]*display: none;/);
  assert.match(css, /#center-overview > #topology-view:not\(\.hidden\)/);
});

test('dashboard hides topology and graph initialization precedes rendering', () => {
  assert.match(nav, /el\.id === 'topology-view'/);
  assert.match(nav, /classList\.remove\('topology-mode'/);
  const open = topology.slice(topology.indexOf('export async function openTopology'));
  assert.ok(open.indexOf('initInteractions();') < open.indexOf('renderTopology();'));
  assert.match(open, /return openCenter\('topology'\)/);
  assert.match(open, /\$\('#center-overview'\)\.prepend\(\$\('#topology-view'\)\)/);
  assert.doesNotMatch(topology, /\$\('#topology-view'\)\.showModal\(/);
  assert.match(topology, /\$\('#topo-service-dialog'\)\.showModal\(/);
});

const fleet = await source('../public/ui/fleet.js');
test('center navigation preserves the graph before resetting tab contents', () => {
  assert.ok(fleet.indexOf("$('#operations-center').append(topologyView)") < fleet.indexOf("$('#'+id).innerHTML"));
  assert.match(fleet, /else if \(kind === 'topology'\) await loadTopologyCenter\(\)/);
});
