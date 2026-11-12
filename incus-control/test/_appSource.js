import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

// public/app.js is an entry point; the UI code lives in public/ui/*.js. Many tests assert on the
// UI's source text (there is no browser in the test run), so this stitches the modules back into
// one string, in the order they appear in the page's load order, with the entry file last.
const MODULES = [
  'core', 'state', 'bulk', 'feedback', 'dashboard', 'alerts', 'instances', 'drawer', 'actions',
  'widgets', 'resources', 'workloadPorts', 'logs', 'instanceConfig', 'recovery', 'nav', 'cluster',
  'fleet', 'operations', 'updatesGitops', 'centerMeta', 'centers', 'create', 'explain', 'jarvis',
  'forwards', 'loadBalancers', 'commandPalette', 'topology', 'connectionDoctor', 'wiring',
];
const files = [...MODULES.map((m) => `../public/ui/${m}.js`), '../public/app.js'].map((p) => new URL(p, import.meta.url));

// `export` is dropped from declarations so tests that slice a function out of this text and
// evaluate it in isolation (new Function / vm) still parse.
const stitch = (parts) => parts.join('\n').replace(/^export (?=(?:async )?function|const|let)/gm, '');

export const readAppSourceSync = () => stitch(files.map((f) => readFileSync(f, 'utf8')));
export const readAppSource = async () => stitch(await Promise.all(files.map((f) => readFile(f, 'utf8'))));
