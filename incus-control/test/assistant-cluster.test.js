import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function toolReply(prose, name, input) {
  return { role: 'assistant', content: [...(prose ? [{ type: 'text', text: prose }] : []), { type: 'tool_use', id: 'toolu_test', name, input }] };
}
function textReply(text) {
  return { role: 'assistant', content: [{ type: 'text', text }] };
}
function findToolResult(messages) {
  const msg = [...messages].reverse().find((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
  return msg && msg.content.find((b) => b.type === 'tool_result');
}

const clusterClient = {
  getCluster: async () => ({ enabled: true }),
  listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }],
  getClusterMemberState: async () => ({ sysinfo: { total_ram: 17179869184, free_ram: 8589934592 } }),
  getResources: async () => ({ cpu: { total: 16, sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 9 7900' }] } }),
  listStoragePools: async () => [{ name: 'default' }],
  storagePoolResources: async () => ({ space: { used: 1073741824, total: 10737418240 } }),
  getInstance: async (name) => ({ name, status: 'Stopped', location: 'node-a' }),
};

test('list_cluster_members includes CPU model, thread count, and storage for placement', async () => {
  const chatCalls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      chatCalls.push(args);
      if (chatCalls.length === 1) return toolReply(null, 'list_cluster_members', { server: 'tardis-lab' });
      return textReply('node-b can take it.');
    },
  });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot: async () => 'snapshot', clientFactory: async () => clusterClient });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'where should this VM go?' }] });
  assert.equal(res.status, 200);
  const result = findToolResult(chatCalls[1].messages).content;
  assert.match(result, /AMD Ryzen 9 7900/);
  assert.match(result, /"cpuThreads":16/);
  assert.match(result, /"storageTotal":"10\.0 GiB"/);
  assert.match(result, /"storageUsed":"1\.0 GiB"/);
});

async function chatMove(instance) {
  const moves = [];
  let seen = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      seen = args.messages;
      const answered = args.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
      if (!answered) return toolReply('I can move it.', 'move_instance', { server: 'tardis-lab', instance, target: 'node-b' });
      return textReply('It is running, so a live move has to be explicit.');
    },
  });
  const { app } = await makeApp({
    resolveAssistant,
    buildSnapshot: async () => 'snapshot',
    clientFactory: async () => ({
      ...clusterClient,
      moveInstance: async (...args) => { moves.push(args); },
      getInstance: async (name) => ({ name, status: name === 'web' ? 'Running' : 'Stopped', location: 'node-a' }),
    }),
  });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: `move ${instance}` }] });
  return { res, moves, seen };
}

test('moving a stopped instance is proposed, not performed, and a running instance is not live-migrated unless asked', async () => {
  const stopped = await chatMove('db');
  assert.equal(stopped.res.body.pendingAction.description, 'Move instance "db" on tardis-lab to member node-b');
  assert.match(stopped.res.body.pendingAction.rollback, /back to member node-a/);
  assert.equal(stopped.moves.length, 0);

  const running = await chatMove('web');
  assert.equal(running.res.body.pendingAction, undefined);
  assert.match(findToolResult(running.seen).content, /explicitly asked for a live migration/);
});

test('an approved live move calls moveInstance with live true', async () => {
  const moves = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => toolReply(null, 'move_instance', { server: 'tardis-lab', instance: 'db', target: 'node-b', live: true }),
  });
  const { app } = await makeApp({
    resolveAssistant,
    buildSnapshot: async () => 'snapshot',
    clientFactory: async () => ({ ...clusterClient, moveInstance: async (...args) => { moves.push(args); } }),
  });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chat = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'live migrate db' }] });
  assert.match(chat.body.pendingAction.description, /Live-migrate instance "db"/);
  const approved = await agent.post(`/api/assistant/actions/${chat.body.pendingAction.id}/approve`);
  assert.equal(approved.status, 200);
  assert.deepEqual(moves, [['db', 'node-b', true]]);
});

test('evacuate is proposed with a plain statement of what moves, then calls the cluster action on approval', async () => {
  const calls = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async () => toolReply('I can empty that member.', 'evacuate_member', { server: 'tardis-lab', member: 'node-b' }),
  });
  const { app } = await makeApp({
    resolveAssistant,
    buildSnapshot: async () => 'snapshot',
    clientFactory: async () => ({ ...clusterClient, updateClusterMemberState: async (...args) => { calls.push(args); } }),
  });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const chat = await agent.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'evacuate node-b' }] });
  assert.equal(chat.body.pendingAction.description, 'Evacuate member "node-b" on tardis-lab — every workload on that member is moved to other members');
  assert.match(chat.body.pendingAction.rollback, /not moved back/);
  assert.equal(calls.length, 0);
  const approved = await agent.post(`/api/assistant/actions/${chat.body.pendingAction.id}/approve`);
  assert.equal(approved.status, 200);
  assert.deepEqual(calls, [['node-b', 'evacuate']]);
});

test('an operator cannot propose an evacuation', async () => {
  let seen = [];
  const resolveAssistant = async () => ({
    enabled: true,
    chat: async (args) => {
      seen = args.messages;
      const answered = args.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
      if (!answered) return toolReply(null, 'evacuate_member', { server: 'tardis-lab', member: 'node-b' });
      return textReply('That needs an administrator.');
    },
  });
  const { app } = await makeApp({
    users: [{ username: 'op', role: 'operator' }],
    resolveAssistant,
    buildSnapshot: async () => 'snapshot',
    clientFactory: async () => clusterClient,
  });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const operator = await loggedInAgent(app, 'pw', 'op');
  const chat = await operator.post('/api/assistant/chat').send({ messages: [{ role: 'user', content: 'evacuate node-b' }] });
  assert.equal(chat.status, 200);
  assert.equal(chat.body.pendingAction, undefined);
  assert.match(findToolResult(seen).content, /administrator action/);
});
