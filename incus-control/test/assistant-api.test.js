import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/assistant/status reflects whether an API key is configured', async () => {
  const off = await makeApp({ resolveAssistant: async () => ({ enabled: false, explainText: async () => 'unused' }) });
  const adOff = await loggedInAgent(off.app);
  assert.deepEqual((await adOff.get('/api/assistant/status')).body, { enabled: false });

  const on = await makeApp({ resolveAssistant: async () => ({ enabled: true, explainText: async () => 'unused' }) });
  const adOn = await loggedInAgent(on.app);
  assert.deepEqual((await adOn.get('/api/assistant/status')).body, { enabled: true });
});

test('POST /api/assistant/explain returns 501 when unconfigured, and the explanation when configured', async () => {
  const off = await makeApp({ resolveAssistant: async () => ({ enabled: false, explainText: async () => 'unused' }) });
  const adOff = await loggedInAgent(off.app);
  assert.equal((await adOff.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' })).status, 501);

  const explainText = async ({ text, kind }) => `explained(sk-test/${kind}): ${text}`;
  const on = await makeApp({ resolveAssistant: async () => ({ enabled: true, explainText }) });
  const adOn = await loggedInAgent(on.app);
  const res = await adOn.post('/api/assistant/explain').send({ text: 'log line', kind: 'log' });
  assert.equal(res.status, 200);
  assert.equal(res.body.explanation, 'explained(sk-test/log): log line');
});

test('POST /api/assistant/explain rejects empty text and truncates oversized text to its tail before calling explainText', async () => {
  let capturedText = null;
  const explainText = async ({ text }) => { capturedText = text; return 'ok'; };
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: true, explainText }) });
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post('/api/assistant/explain').send({ text: '', kind: 'log' })).status, 400);

  const marker = 'END-OF-LOG-MARKER';
  const oversized = 'x'.repeat(20000) + marker;
  const res = await ad.post('/api/assistant/explain').send({ text: oversized, kind: 'log' });
  assert.equal(capturedText.length, 12000);
  assert.ok(capturedText.endsWith(marker), 'truncation should keep the tail of the input, not the head');
  assert.equal(res.body.truncated, true);

  const normalRes = await ad.post('/api/assistant/explain').send({ text: 'short log line', kind: 'log' });
  assert.ok(!normalRes.body.truncated);
});

test('any authenticated role can use the assistant endpoints (not operator/admin-gated)', async () => {
  const explainText = async () => 'ok';
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: true, explainText }), users: [{ username: 'val', role: 'viewer' }] });
  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.get('/api/assistant/status')).status, 200);
  assert.equal((await val.post('/api/assistant/explain').send({ text: 'x', kind: 'log' })).status, 200);
});

test('the real resolveAssistant default reflects a saved ollama config with no credential needed (no network call — status is a pure sync check)', async () => {
  const { app } = await makeApp({ backupSecret: 'test-secret' });
  const agent = await loggedInAgent(app);
  await agent.put('/api/assistant/config').send({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' }).expect(200);
  const res = await agent.get('/api/assistant/status');
  assert.equal(res.body.enabled, true);
});

test('the real resolveAssistant default decrypts a stored credential via BACKUP_SECRET (still no network call — status only checks enabled)', async () => {
  const { app } = await makeApp({ backupSecret: 'test-secret' });
  const agent = await loggedInAgent(app);
  await agent.put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-test-value' }).expect(200);
  const res = await agent.get('/api/assistant/status');
  assert.equal(res.body.enabled, true);
});

test('POST /api/assistant/chat returns 501 when disabled', async () => {
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: false }) });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 501);
});

test('POST /api/assistant/chat returns 400 when messages is missing or empty', async () => {
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: true, chat: async () => 'unused' }) });
  const agent = await loggedInAgent(app);
  const missing = await agent.post('/api/assistant/chat').send({});
  assert.equal(missing.status, 400);
  const empty = await agent.post('/api/assistant/chat').send({ messages: [] });
  assert.equal(empty.status, 400);
});

test('POST /api/assistant/chat builds the system prompt from the persona + snapshot and returns the reply', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'Jarvis reply text.'; } });
  const buildSnapshot = async () => 'Fleet snapshot (1 server):\n- tardis-lab: reachable, 2/3 instances running, confidence 90% (excellent), worst storage pool 40%\n\nActive alerts (0):\nNo active alerts.';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'which servers are unhealthy?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Jarvis reply text.');
  assert.equal(res.body.trimmed, false);
  assert.match(chatCalls[0].system, /tardis-lab: reachable/);
  assert.deepEqual(chatCalls[0].messages, [{ role: 'user', content: 'which servers are unhealthy?' }]);
});

test('POST /api/assistant/chat system prompt maps fixable conditions to real write tools when asked to suggest a fix', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'suggest a fix for this' }] });
  const system = chatCalls[0].system;
  assert.match(system, /suggest a fix/);
  assert.match(system, /stopped\/idle workload that should be running.*start_instance/);
  assert.match(system, /missing or stale recovery point.*create_snapshot/);
  assert.match(system, /resource pressure on a specific instance.*update_instance_config/);
});

test('POST /api/assistant/chat system prompt tells Jarvis to say so plainly, not invent an action, for conditions with no matching write tool', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'suggest a fix for this' }] });
  const system = chatCalls[0].system;
  assert.match(system, /NO corresponding write tool in this app/);
  assert.match(system, /never propose a directive this app cannot actually perform/);
});

test('POST /api/assistant/chat trims the oldest messages when the conversation exceeds the length cap, and reports trimmed:true', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'Fleet snapshot (0 servers):\n(no servers registered)\n\nActive alerts (0):\nNo active alerts.';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const oldest = { role: 'user', content: 'x'.repeat(9000) };
  const middle = { role: 'assistant', content: 'y'.repeat(9000) };
  const newest = { role: 'user', content: 'the newest question' };
  const res = await agent.post('/api/assistant/chat').send({ messages: [oldest, middle, newest] });
  assert.equal(res.status, 200);
  assert.equal(res.body.trimmed, true);
  assert.equal(chatCalls[0].messages.some((m) => m === newest || m.content === newest.content), true);
  assert.equal(chatCalls[0].messages.some((m) => m.content === oldest.content), false);
});

test('POST /api/assistant/chat never drops the single most recent message, even if it alone exceeds the cap', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const huge = { role: 'user', content: 'z'.repeat(20000) };
  const res = await agent.post('/api/assistant/chat').send({ messages: [huge] });
  assert.equal(res.status, 200);
  assert.equal(chatCalls[0].messages.length, 1);
});

test('POST /api/assistant/chat strips any role:"system" entries (e.g. client-side trim/error notices) before calling the provider', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const first = { role: 'user', content: 'first' };
  const junk = { role: 'system', content: '(earlier messages were trimmed)' };
  const second = { role: 'user', content: 'second' };
  const res = await agent.post('/api/assistant/chat').send({ messages: [first, junk, second] });
  assert.equal(res.status, 200);
  assert.deepEqual(chatCalls[0].messages, [first, second]);
  assert.equal(chatCalls[0].messages.some((m) => m.role === 'system'), false);
});

test('POST /api/assistant/chat returns 400 when messages contains only system-role junk after filtering', async () => {
  const { app } = await makeApp({ resolveAssistant: async () => ({ enabled: true, chat: async () => 'unused' }) });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'system', content: 'only junk' }] });
  assert.equal(res.status, 400);
});

test('POST /api/assistant/chat executes a list_instances read directive and loops the result back into a follow-up chat() call', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
      return 'You have 1 running instance: myapp.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'myapp', status: 'Running', type: 'container' }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what is running on tardis-lab?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'You have 1 running instance: myapp.');
  assert.equal(chatCalls.length, 2);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('myapp')), true);
});

test('POST /api/assistant/chat executes a get_instance read directive via listInstances (not the plain getInstance call), so live state like memory usage is populated', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"myapp"}\n```';
      return 'myapp is using 512MB of memory.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'myapp', status: 'Running', type: 'container', state: { memory: { usage: 536870912 }, cpu: { usage: 1000 } } }],
    getInstance: async () => { throw new Error('get_instance directive must not call the plain single-instance API — it lacks live state'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'how much memory is myapp using?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'myapp is using 512MB of memory.');
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  // The raw byte count Incus reports must never reach the model directly — it's
  // reformatted into human units (see lib/formatUsage.js) before the tool result
  // is serialized, so a reply like this one can only quote a sensible unit.
  assert.match(toolResultMessage.content, /"memory":"512\.0 MiB"/);
  assert.doesNotMatch(toolResultMessage.content, /536870912/);
});

test('POST /api/assistant/chat surfaces cpuLimit, memoryLimit, and profiles on a get_instance read, so Jarvis can give specific configuration guidance', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"myapp"}\n```';
      return 'myapp has a 2GiB memory limit and no CPU limit, with profile "default".';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listInstances: async () => [{
      name: 'myapp', status: 'Running', type: 'container', profiles: ['default'],
      config: { 'limits.memory': '2GiB' },
      state: { memory: { usage: 0 }, cpu: { usage: 0 } },
    }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what is myapp configured with?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"cpuLimit":""/);
  assert.match(toolResultMessage.content, /"memoryLimit":"2GiB"/);
  assert.match(toolResultMessage.content, /"profiles":\["default"\]/);
});

test('POST /api/assistant/chat proposes update_instance_config as a pendingAction, describing only the field Jarvis actually specified', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Raising the memory limit.\n```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":"1GiB"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const putCalls = [];
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', type: 'container', status: 'Stopped', description: '', config: { 'limits.cpu': '2' } }),
    putInstance: async (name, body) => { putCalls.push({ name, body }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'raise memory to 1GiB on myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.pendingAction.id, 'string');
  assert.equal(res.body.pendingAction.description, 'Update "myapp" on tardis-lab: set memory limit to 1GiB');
  assert.equal(putCalls.length, 0); // nothing executed yet
});

test('POST /api/assistant/chat -> approve for update_instance_config preserves the existing CPU limit when Jarvis only specified memory (regression: omitted fields must not be cleared)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":"1GiB"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const putCalls = [];
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', type: 'container', status: 'Running', description: 'web server', architecture: 'x86_64', devices: {}, profiles: ['default'], config: { 'limits.cpu': '2', 'user.note': 'keep me' } }),
    putInstance: async (name, body) => { putCalls.push({ name, body }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'raise memory to 1GiB on myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.equal(putCalls.length, 1);
  const { config, description, profiles, architecture } = putCalls[0].body;
  assert.equal(config['limits.cpu'], '2'); // untouched, not cleared
  assert.equal(config['limits.memory'], '1GiB');
  assert.equal(config['user.note'], 'keep me'); // advanced key untouched, not wiped
  assert.equal(description, 'web server'); // untouched
  assert.deepEqual(profiles, ['default']);
  assert.equal(architecture, 'x86_64');
});

test('POST /api/assistant/chat proposes a cloud-init update, describing it honestly (only applies on first boot)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cloudInitUserData":"#cloud-config\\npackages:\\n  - htop"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', type: 'container', status: 'Stopped', description: '', config: {} }),
    putInstance: async () => ({}),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'add htop to myapp via cloud-init' }] });
  assert.equal(res.status, 200);
  assert.match(res.body.pendingAction.description, /cloud-init config updated/);
  assert.match(res.body.pendingAction.description, /only runs on an instance's first boot/);
});

test('POST /api/assistant/chat -> approve for update_instance_config preserves an existing cloud-init.user-data when Jarvis only specified an unrelated field (same omitted-fields-not-cleared regression as CPU/memory)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":"1GiB"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const putCalls = [];
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', type: 'container', status: 'Running', description: '', architecture: 'x86_64', devices: {}, profiles: ['default'], config: { 'cloud-init.user-data': '#cloud-config\npackages:\n  - htop' } }),
    putInstance: async (name, body) => { putCalls.push({ name, body }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'raise memory to 1GiB on myapp' }] });
  const id = chatRes.body.pendingAction.id;
  await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(putCalls[0].body.config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
  assert.equal(putCalls[0].body.config['limits.memory'], '1GiB');
});

test('POST /api/assistant/chat treats an invalid update_instance_config memory value as a tool error, not a pendingAction', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":"not-a-size"}}\n```';
      return 'That is not a valid memory size — how much would you like?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', type: 'container', status: 'Stopped', description: '', config: {} }),
    putInstance: async () => { throw new Error('must not be called'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'set memory to garbage on myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction, undefined);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('Memory limit must be')), true);
});

test('POST /api/assistant/chat treats an update_instance_config for an unknown instance as a tool error', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"does-not-exist","spec":{"memory":"1GiB"}}\n```';
      return 'I could not find that instance.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ getInstance: async () => { throw new Error('not found'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'update does-not-exist' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction, undefined);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('unknown instance')), true);
});

test('POST /api/assistant/chat update_instance_config notes when a restart is required (running VM)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myvm","spec":{"cpu":"4"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ getInstance: async () => ({ name: 'myvm', type: 'virtual-machine', status: 'Running', description: '', config: { 'limits.cpu': '2' } }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'raise myvm cpu to 4' }] });
  assert.match(res.body.pendingAction.description, /requires a restart/);
});

test('POST /api/assistant/chat executes a list_snapshots read directive and folds the normalized result into the reply', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab","instance":"myapp"}\n```';
      return 'myapp has 2 snapshots: before-upgrade and nightly-1.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listSnapshots: async (name) => {
      assert.equal(name, 'myapp');
      return [
        { name: 'before-upgrade', created_at: '2026-08-01T00:00:00Z', stateful: false, expires_at: '' },
        { name: 'nightly-1', created_at: '2026-08-05T00:00:00Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' },
      ];
    },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what snapshots does myapp have?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'myapp has 2 snapshots: before-upgrade and nightly-1.');
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"before-upgrade"/);
  assert.match(toolResultMessage.content, /"name":"nightly-1"/);
  assert.match(toolResultMessage.content, /"expiresAt":null/);
});

test('POST /api/assistant/chat executes a list_images read directive, formatting size in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_images","server":"tardis-lab"}\n```';
      return 'tardis-lab has one cached image: debian 12.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listImages: async () => [{ aliases: [{ name: 'debian12' }], properties: { os: 'Debian', release: '12', description: 'Debian 12' }, architecture: 'x86_64', type: 'container', fingerprint: 'abc123', size: 536870912, cached: true, last_used_at: '', uploaded_at: '2026-08-01T00:00:00Z' }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what images are cached on tardis-lab?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'tardis-lab has one cached image: debian 12.');
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"size":"512\.0 MiB"/);
  assert.doesNotMatch(toolResultMessage.content, /536870912/);
});

test('POST /api/assistant/chat executes a search_remote_images read directive, filtering by query (case-insensitive substring match on alias/os/release)', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":"UBUNTU"}\n```';
      return 'There are Ubuntu Noble and Ubuntu Jammy images available.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ serverInfo: async () => ({ environment: { architectures: ['x86_64'] } }) });
  const fetchRemoteImages = async ({ imageServer: _imageServer, arch }) => {
    assert.equal(arch, 'amd64');
    return [
      { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'Noble', releaseRaw: 'noble', serial: '1', variant: 'default', container: true, vm: false },
      { alias: 'ubuntu/jammy', os: 'Ubuntu', release: 'Jammy', releaseRaw: 'jammy', serial: '1', variant: 'default', container: true, vm: false },
      { alias: 'debian/12', os: 'Debian', release: '12', releaseRaw: '12', serial: '1', variant: 'default', container: true, vm: false },
    ];
  };
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, fetchRemoteImages });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what ubuntu images are available on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /ubuntu\/noble/);
  assert.match(toolResultMessage.content, /ubuntu\/jammy/);
  assert.doesNotMatch(toolResultMessage.content, /debian/);
});

test('POST /api/assistant/chat executes a list_cluster_members read directive on a non-clustered server, returning enabled:false', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
      return 'tardis-lab is not part of a cluster.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ getCluster: async () => ({ enabled: false }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'is tardis-lab clustered?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"enabled":false/);
});

test('POST /api/assistant/chat executes a list_cluster_members read directive on a clustered server, formatting member memory in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
      return 'tardis-lab has 2 cluster members.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1', status: 'Online', roles: ['database-leader'], architecture: 'x86_64' }, { server_name: 'node2', status: 'Online', roles: [], architecture: 'x86_64' }],
    getClusterMemberState: async () => ({ sysinfo: { total_ram: 17179869184, free_ram: 8589934592, cpu_threads: 8 } }),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what are the cluster members on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"node1"/);
  assert.match(toolResultMessage.content, /"memoryTotal":"16\.0 GiB"/);
  assert.match(toolResultMessage.content, /"memoryUsed":"8\.0 GiB"/);
  assert.doesNotMatch(toolResultMessage.content, /17179869184/);
});

test('POST /api/assistant/chat executes a get_confidence read directive, returning infrastructure + per-workload confidence', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_confidence","server":"tardis-lab"}\n```';
      return 'The workload "web" has a confidence score reflecting its current state.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'web', status: 'Running' }],
    getResources: async () => ({}),
    listStoragePools: async () => [],
    listSnapshots: async () => [],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'why does web have a low confidence score on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"web"/);
  assert.match(toolResultMessage.content, /infrastructure/);
});

test('POST /api/assistant/chat executes a get_updates read directive, scoped to the requested server only', async () => {
  const { createUpdatesStore } = await import('../lib/updatesStore.js');
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_updates","server":"tardis-lab"}\n```';
      return 'tardis-lab is running an outdated Incus version.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({});
  const { app, dir } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const serverId = (await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const otherId = 'some-other-server-id';
  const updatesStore = createUpdatesStore(`${dir}/updates.json`);
  await updatesStore.saveDaemonScan({ [serverId]: { version: '7.0.1', outdated: true, mismatched: false }, [otherId]: { version: '7.3.0', outdated: false, mismatched: false } });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'is tardis-lab up to date?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"outdated":true/);
  assert.doesNotMatch(toolResultMessage.content, /7\.3\.0/);
});

test('POST /api/assistant/chat executes a list_alerts read directive, scoped to the requested server only, with full per-alert detail', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_alerts","server":"tardis-lab"}\n```';
      return 'tardis-lab has one active warning: a storage pool is 92% full.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({});
  const { app, dir } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const serverId = (await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const otherId = 'some-other-server-id';
  const alertsFile = {
    schemaVersion: 1,
    config: { rules: {}, webhook: null },
    active: {
      [`${serverId}:storage-pressure:default`]: { key: `${serverId}:storage-pressure:default`, rule: 'storage-pressure', serverId, subject: 'default', severity: 'warning', title: 'Storage pool default at 92%', message: 'Pool default on tardis-lab is 92% full (threshold 85%).', state: 'active', firstSeen: '2026-08-01T00:00:00Z', lastSeen: '2026-08-14T00:00:00Z' },
      [`${otherId}:server-unreachable:`]: { key: `${otherId}:server-unreachable:`, rule: 'server-unreachable', serverId: otherId, subject: '', severity: 'critical', title: 'other-server is unreachable', message: 'x', state: 'active', firstSeen: '2026-08-01T00:00:00Z', lastSeen: '2026-08-14T00:00:00Z' },
    },
    history: [],
    evaluatorState: { seenRunning: [], lastRunCursor: null },
  };
  await writeFile(join(dir, 'alerts.json'), JSON.stringify(alertsFile, null, 2));
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what alerts are active on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /storage-pressure/);
  assert.match(toolResultMessage.content, /Pool default on tardis-lab is 92% full/);
  assert.match(toolResultMessage.content, /"subject":"default"/);
  assert.doesNotMatch(toolResultMessage.content, /other-server is unreachable/); // other server's alert must not leak in
});

test('POST /api/assistant/chat executes a get_backups read directive, combining backup list and schedule', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"get_backups","server":"tardis-lab","instance":"web"}\n```';
      return 'web has one backup and a daily schedule.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listBackups: async () => [{ name: 'backup-1', created_at: '2026-08-01T00:00:00Z', expires_at: '', instance_only: false, optimized_storage: false }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const serverId = (await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const admin = agent;
  await admin.put(`/api/servers/${serverId}/instances/web/backup-schedule`).send({ enabled: true, kind: 'daily', hour: 3, minute: 0, keepLast: 5 });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what backups exist for web on tardis-lab?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /backup-1/);
  assert.match(toolResultMessage.content, /daily/);
});

test('POST /api/assistant/chat executes a list_networks read directive', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_networks","server":"tardis-lab"}\n```';
      return 'tardis-lab has one network: br0 (bridge).';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true, description: '' }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what networks does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"br0"/);
  assert.match(toolResultMessage.content, /"type":"bridge"/);
});

test('POST /api/assistant/chat executes a list_storage_pools read directive, formatting used/total in human units', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_storage_pools","server":"tardis-lab"}\n```';
      return 'tardis-lab has one storage pool: default, using 1.0 GiB of 10.0 GiB.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listStoragePools: async () => [{ name: 'default', driver: 'dir' }],
    storagePoolResources: async () => ({ space: { used: 1073741824, total: 10737418240 } }),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what storage pools does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"used":"1\.0 GiB"/);
  assert.match(toolResultMessage.content, /"total":"10\.0 GiB"/);
  assert.doesNotMatch(toolResultMessage.content, /1073741824/);
});

test('POST /api/assistant/chat executes a list_profiles read directive', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_profiles","server":"tardis-lab"}\n```';
      return 'tardis-lab has one profile: default, used by 3 instances.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listProfiles: async () => [{ name: 'default', description: '', used_by: ['/1.0/instances/a', '/1.0/instances/b', '/1.0/instances/c'] }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what profiles does tardis-lab have?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"name":"default"/);
  assert.match(toolResultMessage.content, /"usedBy":3/);
});

test('POST /api/assistant/chat treats a list_snapshots directive naming an unknown server as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"nonexistent","instance":"myapp"}\n```';
      return 'Sorry, I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listSnapshots: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'what snapshots does myapp have?' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Sorry, I could not find that server.');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('unknown server')), true);
});

test('POST /api/assistant/chat formats a list_instances tool result\'s cpu field as a human duration, not a raw nanosecond counter', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
      return 'myapp has used a bit of CPU time.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'myapp', status: 'Running', type: 'container', state: { memory: { usage: 0 }, cpu: { usage: 8100e9 } } }],
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'how much cpu has myapp used?' }] });
  assert.equal(res.status, 200);
  const toolResultMessage = chatCalls[1].messages.find((m) => m.role === 'user' && m.content.includes('[Tool result]'));
  assert.match(toolResultMessage.content, /"cpuTime":"2h 15m of CPU time \(cumulative since start\)"/);
  assert.doesNotMatch(toolResultMessage.content, /8100000000000/);
});

test('POST /api/assistant/chat treats a get_instance directive naming an unknown instance as a tool error, not a route failure', async () => {
  let secondCallMessages = null;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      if (!secondCallMessages) { secondCallMessages = 'pending'; return '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"does-not-exist"}\n```'; }
      secondCallMessages = args.messages;
      return 'I could not find that instance.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'myapp', status: 'Running', type: 'container' }] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I could not find that instance.');
  assert.equal(secondCallMessages.some((m) => m.content.includes('unknown instance')), true);
});

test('POST /api/assistant/chat never returns the intermediate tool-loop messages to the client — only the final reply', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => {
      calls += 1;
      return calls === 1
        ? '```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```'
        : 'Final answer.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ listInstances: async () => [] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Final answer.');
  assert.equal('messages' in res.body, false);
});

test('POST /api/assistant/chat treats a directive naming an unknown server as a tool error, not a route failure', async () => {
  let secondCallMessages = null;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      if (!secondCallMessages) { secondCallMessages = 'pending'; return '```jarvis-action\n{"type":"read","tool":"list_instances","server":"does-not-exist"}\n```'; }
      secondCallMessages = args.messages;
      return 'I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I could not find that server.');
  assert.equal(secondCallMessages.some((m) => m.content.includes('unknown server')), true);
});

test('POST /api/assistant/chat caps read-tool round-trips at 3 and returns the last visible text with a note', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => { calls += 1; return `still checking\n\`\`\`jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n\`\`\``; },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ listInstances: async () => [] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.equal(res.status, 200);
  assert.equal(calls, 3);
  assert.match(res.body.reply, /still checking/);
  assert.match(res.body.reply, /stopped checking more details/);
});

test('POST /api/assistant/chat nudges the model to retry when it describes a proposal without emitting the fenced block, then proposes normally on the retry', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return 'I will propose deleting "myapp". Here\'s the proposal:\n\nPlease confirm to proceed.';
      return 'Deleting it now.\n```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({});
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(chatCalls.length, 2);
  assert.ok(res.body.pendingAction, 'expected the retry to actually produce a pendingAction');
  assert.match(res.body.pendingAction.description, /myapp/);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('did not include the fenced')), true);
});

test('POST /api/assistant/chat only nudges once, then returns the dead-end prose as-is if the model still does not emit a block', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => { calls += 1; return `I will propose this again (attempt ${calls}). Here's the proposal:`; },
  });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'do something' }] });
  assert.equal(res.status, 200);
  assert.equal(calls, 2); // one original reply + exactly one nudge retry, not looping further
  assert.equal(res.body.pendingAction, undefined);
  assert.match(res.body.reply, /attempt 2/);
});

test('POST /api/assistant/chat does not nudge a directive-less reply that never mentions proposing anything', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => { calls += 1; return 'tardis-lab has 3 running instances and 1 stopped.'; },
  });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'how many instances' }] });
  assert.equal(res.status, 200);
  assert.equal(calls, 1); // plain informational answer, no retry triggered
  assert.equal(res.body.reply, 'tardis-lab has 3 running instances and 1 stopped.');
});

test('POST /api/assistant/chat proposes a create_instance write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can set that up.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a container' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can set that up.');
  assert.equal(typeof res.body.pendingAction.id, 'string');
  assert.match(res.body.pendingAction.description, /myapp/);
  assert.equal(createCalls.length, 0); // nothing executed yet
});

test('POST /api/assistant/chat proposes a create_snapshot write directive (explicit name) as a pendingAction instead of executing it', async () => {
  const snapshotCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can snapshot that.\n```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async (name, snap, stateful) => { snapshotCalls.push({ name, snap, stateful }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp before I upgrade it, call it before-upgrade' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can snapshot that.');
  assert.equal(res.body.pendingAction.description, 'Create snapshot "before-upgrade" of myapp on tardis-lab');
  assert.equal(snapshotCalls.length, 0);
});

test('POST /api/assistant/chat proposes a create_snapshot write directive with no name, auto-generating a timestamped one', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async () => ({ ok: true }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  assert.equal(res.status, 200);
  assert.match(res.body.pendingAction.description, /^Create snapshot "snapshot-\d{8}-\d{6}" of myapp on tardis-lab$/);
});

test('POST /api/assistant/chat treats a create_snapshot directive naming an unknown server as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"nonexistent","instance":"myapp","spec":{}}\n```';
      return 'Sorry, I could not find that server.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Sorry, I could not find that server.');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('unknown server')), true);
});

test('POST /api/assistant/chat proposes a delete_snapshot write directive as a pendingAction instead of executing it', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can remove that.\n```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteSnapshot: async (name, snap) => { deleteCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete the before-upgrade snapshot on myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I can remove that.');
  assert.equal(res.body.pendingAction.description, 'Delete snapshot "before-upgrade" of myapp on tardis-lab');
  assert.equal(deleteCalls.length, 0);
});

test('POST /api/assistant/chat proposes a restore_snapshot write directive with an explicit consequence warning in the description', async () => {
  const restoreCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can restore that.\n```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ restoreSnapshot: async (name, snap) => { restoreCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restore myapp to before-upgrade' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Restore instance "myapp" to snapshot "before-upgrade" on tardis-lab — this overwrites the instance\'s current state');
  assert.equal(restoreCalls.length, 0);
});

test('POST /api/assistant/chat proposes a start_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Starting it up.\n```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'start myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'Starting it up.');
  assert.equal(res.body.pendingAction.description, 'Start instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});

test('POST /api/assistant/chat proposes a stop_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Stopping it.\n```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'stop myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Stop instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});

test('POST /api/assistant/chat proposes a restart_instance write directive as a pendingAction instead of executing it', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Restarting it.\n```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restart myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Restart instance "myapp" on tardis-lab');
  assert.equal(actionCalls.length, 0);
});

test('POST /api/assistant/chat proposes a delete_instance write directive with a description warning about lost snapshots', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I will remove it.\n```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteInstance: async (name) => { deleteCalls.push(name); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I will remove it.');
  assert.equal(res.body.pendingAction.description, 'Delete instance "myapp" on tardis-lab — this permanently destroys the instance and all its snapshots');
  assert.equal(deleteCalls.length, 0);
});

test('POST /api/assistant/chat proposes a set_instance_profiles write directive as a pendingAction instead of executing it', async () => {
  const patchCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I will set that.\n```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ patchInstance: async (name, body) => { patchCalls.push({ name, body }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'attach high-cpu to myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I will set that.');
  assert.equal(res.body.pendingAction.description, 'Set profiles for "myapp" to [default, high-cpu] on tardis-lab');
  assert.equal(patchCalls.length, 0);
});

test('every proposed write directive includes rollback guidance appropriate to that action', async () => {
  const buildSnapshot = async () => 'snapshot';
  const cases = [
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: delete instance "myapp" on tardis-lab\./,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: delete snapshot "before-upgrade" of myapp on tardis-lab.*instance itself is untouched/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"old"}\n```',
      clientFactory: async () => ({}),
      expected: /cannot be undone.*snapshot.*data is gone/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"old"}\n```',
      clientFactory: async () => ({}),
      expected: /cannot be undone automatically.*overwrites the instance's current state/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: stop instance "myapp" on tardis-lab\./,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: start instance "myapp" on tardis-lab\./,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```',
      clientFactory: async () => ({}),
      expected: /Nothing to undo/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```',
      clientFactory: async () => ({}),
      expected: /cannot be undone.*instance and all its snapshots are permanently gone/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["high-cpu"]}\n```',
      clientFactory: async () => ({ getInstance: async () => ({ profiles: ['default'] }) }),
      expected: /To undo: set profiles for "myapp" on tardis-lab back to \[default\]\./,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"net0"}}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: delete network "net0" on tardis-lab\./,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool0"}}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: delete storage pool "pool0" on tardis-lab.*only possible while nothing is using it/,
    },
    {
      chatReply: '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"prof0"}}\n```',
      clientFactory: async () => ({}),
      expected: /To undo: delete profile "prof0" on tardis-lab.*only possible while no instance uses it/,
    },
  ];
  for (const { chatReply, clientFactory, expected } of cases) {
    const resolveAssistant = async () => ({ enabled: true, chat: async () => chatReply });
    const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
    const agent = await loggedInAgent(app);
    await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
    const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'do it' }] });
    assert.equal(res.status, 200, `unexpected status for ${chatReply}`);
    assert.match(res.body.pendingAction.rollback, expected, `for directive: ${chatReply}`);
  }
});

test('a set_instance_profiles rollback falls back to generic guidance when the instance lookup fails', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["high-cpu"]}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ getInstance: async () => { throw new Error('not found'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'set profiles' }] });
  assert.equal(res.status, 200);
  assert.match(res.body.pendingAction.rollback, /back to whatever they were before/);
});

test('POST /api/assistant/chat refuses to propose a write directive for a tool disabled by administrator policy, and never emits a pendingAction', async () => {
  let secondCallMessages = null;
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      if (!secondCallMessages) { secondCallMessages = 'pending'; return '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```'; }
      secondCallMessages = args.messages;
      return 'Deleting instances is disabled by policy, so I cannot do that.';
    },
  });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ deleteInstance: async () => { throw new Error('must never be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await agent.put('/api/assistant/policy').send({ disabledActions: ['delete_instance'] }).expect(200);
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction, undefined);
  assert.equal(res.body.reply, 'Deleting instances is disabled by policy, so I cannot do that.');
  assert.equal(secondCallMessages.some((m) => m.content.includes('disabled by administrator policy')), true);
});

test('POST /api/assistant/chat includes disabled tool names in the system prompt sent to the provider', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async (args) => { chatCalls.push(args); return 'ok'; } });
  const buildSnapshot = async () => 'snapshot';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  await agent.put('/api/assistant/policy').send({ disabledActions: ['delete_instance', 'create_network'] }).expect(200);
  await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'q' }] });
  assert.match(chatCalls[0].system, /DISABLED.*delete_instance/);
  assert.match(chatCalls[0].system, /create_network/);
});

test('POST /api/assistant/actions/:id/approve rejects a ticket whose action was disabled by policy after it was proposed', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const deleteCalls = [];
  const clientFactory = async () => ({ instanceAction: async () => ({}), deleteInstance: async (n) => { deleteCalls.push(n); return {}; }, getInstance: async () => ({ status: 'Stopped' }) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  const id = proposeRes.body.pendingAction.id;
  await agent.put('/api/assistant/policy').send({ disabledActions: ['delete_instance'] }).expect(200);
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 403);
  assert.match(approveRes.body.error, /disabled by administrator policy/);
  assert.equal(deleteCalls.length, 0);
  // The ticket was consumed by the failed attempt — it can't be replayed even if policy reverts.
  await agent.put('/api/assistant/policy').send({ disabledActions: [] }).expect(200);
  const secondApprove = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(secondApprove.status, 404);
});

test('POST /api/assistant/actions/:id/approve requires operator role', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async () => ({}) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'viewer1', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await admin.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const viewer = await loggedInAgent(app, 'pw', 'viewer1');
  const res = await viewer.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(res.status, 403);
});

test('POST /api/assistant/actions/:id/approve requires the SAME session that proposed it', async () => {
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async () => ({}) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'admin2', role: 'admin' }] });
  const proposer = await loggedInAgent(app);
  await proposer.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await proposer.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const otherAdmin = await loggedInAgent(app, 'pw', 'admin2');
  const res = await otherAdmin.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(res.status, 403);
});

test('POST /api/assistant/actions/:id/approve executes the exact spec Jarvis proposed, via the SAME createInstance the direct API uses, then a second approve on the same id 404s', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const proposeRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'myapp');
  assert.equal(createCalls[0].source.alias, 'images:debian/12');
  const secondApprove = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(secondApprove.status, 404);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_snapshot ticket to client.createSnapshot with (instance, name, false)', async () => {
  const snapshotCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createSnapshot: async (name, snap, stateful) => { snapshotCalls.push({ name, snap, stateful }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'snapshot myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(snapshotCalls.length, 1);
  assert.deepEqual(snapshotCalls[0], { name: 'myapp', snap: 'before-upgrade', stateful: false });
});

test('POST /api/assistant/actions/:id/approve dispatches a delete_snapshot ticket to client.deleteSnapshot and returns 200', async () => {
  const deleteCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ deleteSnapshot: async (name, snap) => { deleteCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete before-upgrade on myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(deleteCalls.length, 1);
  assert.deepEqual(deleteCalls[0], { name: 'myapp', snap: 'before-upgrade' });
});

test('POST /api/assistant/actions/:id/approve dispatches a restore_snapshot ticket to client.restoreSnapshot and returns 200', async () => {
  const restoreCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ restoreSnapshot: async (name, snap) => { restoreCalls.push({ name, snap }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restore myapp to before-upgrade' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'before-upgrade', instance: 'myapp' });
  assert.equal(restoreCalls.length, 1);
  assert.deepEqual(restoreCalls[0], { name: 'myapp', snap: 'before-upgrade' });
});

test('POST /api/assistant/actions/:id/approve dispatches a start_instance ticket to client.instanceAction with (instance, "start") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'start myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp', instance: 'myapp' });
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'start' });
});

test('POST /api/assistant/actions/:id/approve dispatches a stop_instance ticket to client.instanceAction with (instance, "stop") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'stop myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'stop' });
});

test('POST /api/assistant/actions/:id/approve dispatches a restart_instance ticket to client.instanceAction with (instance, "restart") and returns 200', async () => {
  const actionCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ instanceAction: async (name, action) => { actionCalls.push({ name, action }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'restart myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.equal(actionCalls.length, 1);
  assert.deepEqual(actionCalls[0], { name: 'myapp', action: 'restart' });
});

test('POST /api/assistant/actions/:id/approve dispatches a delete_instance ticket to deleteInstanceWithStop (via the shared function, stopping a running instance first) and returns 200', async () => {
  const calls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getInstance: async () => ({ name: 'myapp', status: 'Running' }),
    instanceAction: async (n, a, o) => { calls.push(['action', n, a, o.force]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'delete myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp' });
  // Proves the approve dispatch goes through the SAME deleteInstanceWithStop logic
  // (auto-stop-if-running), not a bare client.deleteInstance(name) call.
  assert.deepEqual(calls, [['action', 'myapp', 'stop', true], ['delete', 'myapp']]);
});

test('POST /api/assistant/actions/:id/approve dispatches a set_instance_profiles ticket to client.patchInstance and returns 200', async () => {
  const patchCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ patchInstance: async (name, body) => { patchCalls.push({ name, body }); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'attach high-cpu to myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.body, { ok: true, name: 'myapp' });
  assert.equal(patchCalls.length, 1);
  assert.deepEqual(patchCalls[0], { name: 'myapp', body: { profiles: ['default', 'high-cpu'] } });
});

test('POST /api/assistant/chat proposes a create_network write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async (body, target) => { createCalls.push({ body, target }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create bridge network "br-jarvis" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_network proposal (bad values for the driver-specific form) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","values":{}}}\n```';
      return 'That network needs a parent interface — which one should I use?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That network needs a parent interface — which one should I use?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_network ticket to createNetworkWithRollback and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'br-jarvis' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
  assert.equal(createCalls[0].body.name, 'br-jarvis');
  assert.equal(createCalls[0].body.type, 'bridge');
});

test('POST /api/assistant/chat resolves a real perMember array from the cluster member list before issuing a create_network ticket (clustered server)', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async () => ({}),
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  assert.equal(res.status, 200);
  assert.ok(res.body.pendingAction, 'expected a pendingAction to be proposed, not a validation failure');
});

test('POST /api/assistant/chat leaves perMember empty for a non-clustered server (regression: single-server path unchanged)', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: false }),
    createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a bridge network called br-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
});

test('POST /api/assistant/chat treats an incomplete spec.perMember for a network type needing per-member fields as a tool error, not a route failure (clustered server) — macvlan\'s "parent" field is the only currently-schema\'d required-per-member field in this codebase (no pool driver has one), so this uses create_network, not create_storage_pool', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","perMember":{"node1":{"parent":"eth0"}}}}\n```';
      return 'I need a parent interface for node2 as well — which one should I use there?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async () => { throw new Error('must not be called'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0, parent eth0 on node1' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'I need a parent interface for node2 as well — which one should I use there?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('every member')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_network ticket with a resolved clustered perMember, producing per-member-then-final calls', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","perMember":{"node1":{"parent":"eth0"},"node2":{"parent":"eth1"}}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createNetwork: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a macvlan network called mv0, parent eth0 on node1 and eth1 on node2' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 3);
  assert.deepEqual(createCalls.map((c) => c.target), ['node1', 'node2', null]);
  assert.equal(createCalls[0].body.config.parent, 'eth0');
  assert.equal(createCalls[1].body.config.parent, 'eth1');
});

test('POST /api/assistant/chat proposes a create_storage_pool write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async (body, target) => { createCalls.push({ body, target }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a dir storage pool called pool-jarvis' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create dir storage pool "pool-jarvis" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_storage_pool proposal (missing required driver-specific field) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"ceph","name":"cephpool","values":{}}}\n```';
      return 'That pool needs an OSD pool name — which one should I use?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a ceph pool called cephpool' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That pool needs an OSD pool name — which one should I use?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_storage_pool ticket to createStoragePoolWithRollback and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createStoragePool: async (body, target) => { createCalls.push({ body, target: target || null }); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a dir storage pool called pool-jarvis' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'pool-jarvis' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, null);
  assert.equal(createCalls[0].body.name, 'pool-jarvis');
  assert.equal(createCalls[0].body.driver, 'dir');
});

test('POST /api/assistant/chat proposes a create_profile write directive as a pendingAction instead of executing it', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async (body) => { createCalls.push(body); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a high-cpu profile with 4 cores' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction.description, 'Create profile "high-cpu" on tardis-lab');
  assert.equal(createCalls.length, 0);
});

test('POST /api/assistant/chat treats an invalid create_profile proposal (bad cpu format) as a tool error, not a route failure', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"bad-cpu","cpu":"not-a-number"}}\n```';
      return 'That CPU value is not valid — how many cores would you like?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async () => { throw new Error('must not be called'); } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a profile called bad-cpu with weird cpu' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.reply, 'That CPU value is not valid — how many cores would you like?');
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]')), true);
});

test('POST /api/assistant/actions/:id/approve dispatches a create_profile ticket to client.createProfile with merged config and returns 201', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async (body) => { createCalls.push(body); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a high-cpu profile with 4 cores' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.deepEqual(approveRes.body, { ok: true, name: 'high-cpu' });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'high-cpu');
  assert.equal(createCalls[0].config['limits.cpu'], '4');
});

test('POST /api/assistant/actions/:id/approve dispatches a create_profile ticket with cloud-init.* config keys set, for a reusable cloud-init profile Jarvis proposed', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"cloudinit-base","cloudInitUserData":"#cloud-config\\npackages:\\n  - htop"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createProfile: async (body) => { createCalls.push(body); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'make a cloud-init profile that installs htop' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls[0].config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
});

test('POST /api/assistant/actions/:id/approve dispatches a create_instance ticket with cloud-init.* config keys set, for a ready-to-boot VM Jarvis proposed', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myvm","type":"virtual-machine","image":"images:debian/12","cloudInitUserData":"#cloud-config\\npackages:\\n  - htop"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create a debian VM that installs htop via cloud-init' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls[0].config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
});

test('POST /api/assistant/actions/:id/approve still dispatches a create_instance ticket to client.createInstance exactly as before (regression check for the kind-based dispatch)', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12"}}\n```' });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return { ok: true }; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create myapp' }] });
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].name, 'myapp');
});

test('POST /api/assistant/chat resolves a create_instance target member against the real cluster member list, then approval passes it through to client.createInstance', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => 'Placing it on node2.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":"node2"}}\n```',
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createInstance: async (spec, target) => { createCalls.push({ spec, target }); return { ok: true }; },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chatRes = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create myapp on node2' }] });
  assert.equal(chatRes.status, 200);
  assert.match(chatRes.body.pendingAction.description, /member node2/);
  const id = chatRes.body.pendingAction.id;
  const approveRes = await agent.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveRes.status, 201);
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].target, 'node2');
  assert.equal(createCalls[0].spec.name, 'myapp');
});

test('POST /api/assistant/chat treats an unknown create_instance target member as a tool error, not a pendingAction (clustered server)', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":"node9"}}\n```';
      return 'node9 does not exist — did you mean node1 or node2?';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
    createInstance: async () => { throw new Error('must not be called'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create myapp on node9' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction, undefined);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('unknown cluster member') && m.content.includes('node9')), true);
});

test('POST /api/assistant/chat rejects a create_instance target member on a non-clustered server as a tool error', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":"node1"}}\n```';
      return 'This server is not clustered, so I cannot target a specific member.';
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({
    getCluster: async () => ({ enabled: false }),
    createInstance: async () => { throw new Error('must not be called'); },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create myapp on node1' }] });
  assert.equal(res.status, 200);
  assert.equal(res.body.pendingAction, undefined);
  assert.equal(chatCalls[1].messages.some((m) => m.role === 'user' && m.content.includes('[Tool result]') && m.content.includes('not part of a cluster')), true);
});

test('POST /api/assistant/actions/:id/reject discards the proposal without executing it, and does not require operator role', async () => {
  const createCalls = [];
  const resolveAssistant = async () => ({ enabled: true, chat: async () => '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i"}}\n```' });
  const buildSnapshot = async () => 'snapshot';
  const clientFactory = async () => ({ createInstance: async (spec) => { createCalls.push(spec); return {}; } });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory, users: [{ username: 'viewer2', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'viewer2');
  const proposeRes = await viewer.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'create' }] });
  const id = proposeRes.body.pendingAction.id;
  const rejectRes = await viewer.post(`/api/assistant/actions/${id}/reject`);
  assert.equal(rejectRes.status, 200);
  assert.equal(createCalls.length, 0);
  // viewer2 lacks the operator role, so requireRole('operator') middleware rejects
  // the request before the handler ever reaches consume() — 403, not 404. (A 404
  // for "already consumed" is only observable when the caller does hold operator
  // rank; see the dedicated 404-on-double-approve test above, which uses an admin.)
  const approveAttempt = await viewer.post(`/api/assistant/actions/${id}/approve`);
  assert.equal(approveAttempt.status, 403);
});

test('POST /api/assistant/speak returns audio/wav bytes from a successful synthesis', async () => {
  const synthesizeSpeech = async (text) => Buffer.from(`fake-wav-for:${text}`);
  const { app } = await makeApp({ synthesizeSpeech });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/speak').send({ text: 'hello' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
  assert.equal(res.body.toString(), 'fake-wav-for:hello');
});

test('POST /api/assistant/speak returns 400 when text is missing or not a string', async () => {
  const { app } = await makeApp({ synthesizeSpeech: async () => Buffer.from('') });
  const agent = await loggedInAgent(app);
  const missing = await agent.post('/api/assistant/speak').send({});
  assert.equal(missing.status, 400);
  const wrongType = await agent.post('/api/assistant/speak').send({ text: 123 });
  assert.equal(wrongType.status, 400);
});

test('POST /api/assistant/speak propagates a synthesis failure as the error it threw', async () => {
  const synthesizeSpeech = async () => { const e = new Error('speech synthesis failed'); e.statusCode = 502; e.expose = true; throw e; };
  const { app } = await makeApp({ synthesizeSpeech });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/speak').send({ text: 'hello' });
  assert.equal(res.status, 502);
});
