import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/ui/actions.js', import.meta.url), 'utf8');
const consoleSource = source.slice(source.indexOf('let consoleRequestId ='), source.indexOf('export function wireActions'))
  .replace(/export /g, '');
function setup(instance, apiOverride) {
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { textContent: '', value: '', open: false,
      showModal() { this.open = true; } });
    return nodes.get(selector);
  };
  const sockets = [];
  const calls = [];
  const diagnoses = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor(url) { this.url = url; sockets.push(this); }
    send() {}
    close() { this.onclose?.({ code: 1000, reason: '' }); }
  }
  class Terminal {
    cols = 80; rows = 24;
    loadAddon() {} open() {} onData() {} focus() {} write() {} dispose() {}
  }
  const state = { consoleOpen: false, currentServer: 's', currentInstances: [instance] };
  const context = vm.createContext({
    $, appState: state, openConnectionDoctor: options => diagnoses.push(options), Terminal, FitAddon: { FitAddon: class { fit() {} } },
    WebSocket: Socket, TextEncoder, Uint8Array,
    location: { protocol: 'https:', host: 'example.test' },
    window: { addEventListener() {}, removeEventListener() {} },
    api: apiOverride || (async (...args) => { calls.push(args); return { ticket: 't' }; }),
  });
  vm.runInContext(consoleSource, context);
  return { context, state, $, sockets, calls, diagnoses };
}

test('VM defaults to auto and reports serial fallback, real close reasons, and reconnect', async () => {
  const { context, state, $, sockets, calls } = setup({ name: 'vm', type: 'virtual-machine' });
  await context.openConsole('vm');
  assert.equal(calls[0][2].mode, 'auto');
  sockets[0].onmessage({ data: JSON.stringify({ type: 'ready', mode: 'serial', fallback: true }) });
  assert.match($('#console-status').textContent, /Guest shell unavailable.*Serial console connected/);
  sockets[0].onclose({ code: 1011, reason: 'VM is stopped' });
  assert.match($('#console-status').textContent, /VM is stopped/);
  $('#console-mode').value = 'serial';
  await $('#console-mode').onchange();
  assert.equal(calls[1][2].mode, 'serial');
  assert.equal(state.consoleOpen, true);
  const status = $('#console-status').textContent;
  sockets[0].onclose({ code: 1011, reason: 'old failure' });
  assert.equal($('#console-status').textContent, status);
  context.closeConsole();
});

test('container keeps its existing shell connection', async () => {
  const { context, calls } = setup({ name: 'container', type: 'container' });
  await context.openConsole('container');
  assert.equal(calls[0][2].mode, 'shell');
  context.closeConsole();
});

test('closing during ticket creation prevents a late connection', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const { context, state, sockets } = setup({ name: 'vm', category: 'vm' }, () => pending);
  const opening = context.openConsole('vm');
  context.closeConsole();
  resolve({ ticket: 'late' });
  await opening;
  assert.equal(sockets.length, 0);
  assert.equal(state.consoleOpen, false);
});

test('failed console initialization releases the guard so it can be retried', async () => {
  const { context, state, $ } = setup({ name: 'vm', category: 'vm' }, async () => { throw new Error('server unavailable'); });
  await context.openConsole('vm');
  assert.equal(state.consoleOpen, false);
  assert.match($('#console-status').textContent, /server unavailable/);
});


test('a failed console offers diagnosis for its original target and hides the prompt on reconnect', async () => {
  const { context, state, $, sockets, diagnoses, calls } = setup({ name: 'vm', type: 'virtual-machine' });
  await context.openConsole('vm');
  assert.equal($('#console-doctor-prompt').hidden, true);
  sockets[0].onclose({ code: 1006, reason: '' });
  assert.equal($('#console-doctor-prompt').hidden, false);
  state.currentServer = 'different';
  $('#console-run-doctor').onclick();
  assert.equal(diagnoses[0].serverId, 's');
  assert.equal(diagnoses[0].instanceName, 'vm');
  assert.equal(diagnoses[0].reason, 'console-failure');
  await $('#console-reconnect').onclick();
  assert.equal($('#console-doctor-prompt').hidden, true);
  assert.equal(calls.at(-1)[1], '/api/servers/s/instances/vm/console');
  context.closeConsole();
});
