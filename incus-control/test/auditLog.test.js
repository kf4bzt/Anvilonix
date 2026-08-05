import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAuditable, classifyAudit, auditActor, buildAuditEntry } from '../lib/auditLog.js';

test('isAuditable: mutations on /api and auth paths only', () => {
  assert.equal(isAuditable('GET', '/api/servers'), false);
  assert.equal(isAuditable('POST', '/api/servers'), true);
  assert.equal(isAuditable('DELETE', '/api/servers/abc/instances/web'), true);
  assert.equal(isAuditable('POST', '/login'), true);
  assert.equal(isAuditable('POST', '/logout'), true);
  assert.equal(isAuditable('POST', '/healthz'), false);
  assert.equal(isAuditable('GET', '/login'), false);
});

test('classifyAudit: auth, server, user', () => {
  assert.deepEqual(classifyAudit('POST', '/login'), { type: 'auth', action: 'auth.login', resource: undefined, serverId: undefined });
  assert.equal(classifyAudit('POST', '/logout').action, 'auth.logout');
  assert.equal(classifyAudit('POST', '/api/servers').action, 'server.add');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1').action, 'server.remove');
  assert.equal(classifyAudit('PUT', '/api/servers/s1').action, 'server.update');
  assert.equal(classifyAudit('POST', '/api/users').action, 'user.create');
  assert.deepEqual(classifyAudit('DELETE', '/api/users/u1'), { type: 'user', action: 'user.delete', resource: 'u1', serverId: undefined });
});

test('classifyAudit: instance + snapshot + resource carry serverId/resource', () => {
  assert.deepEqual(classifyAudit('POST', '/api/servers/s1/instances'), { type: 'instance', action: 'instance.create', resource: undefined, serverId: 's1' });
  assert.deepEqual(classifyAudit('POST', '/api/servers/s1/instances/web/action'), { type: 'instance', action: 'instance.action', resource: 'web', serverId: 's1' });
  assert.equal(classifyAudit('PUT', '/api/servers/s1/instances/web/config').action, 'instance.config');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1/instances/web').action, 'instance.delete');
  assert.equal(classifyAudit('POST', '/api/servers/s1/instances/web/ports').action, 'instance.ports');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1/instances/web/nics/eth0').action, 'instance.nics');
  assert.equal(classifyAudit('POST', '/api/servers/s1/instances/web/snapshots').action, 'snapshot.create');
  assert.equal(classifyAudit('DELETE', '/api/servers/s1/instances/web/snapshots/s').action, 'snapshot.delete');
  assert.equal(classifyAudit('POST', '/api/servers/s1/networks').action, 'resource.networks.create');
  assert.deepEqual(classifyAudit('DELETE', '/api/servers/s1/storage-pools/p1'), { type: 'resource', action: 'resource.storage-pools.delete', resource: 'p1', serverId: 's1' });
  assert.equal(classifyAudit('PUT', '/api/operations/recommendations/k1').action, 'recommendation.update');
});

test('classifyAudit: unknown path falls back to generic', () => {
  assert.deepEqual(classifyAudit('POST', '/api/whatever/x'), { type: 'api', action: 'POST /api/whatever/x', resource: undefined, serverId: undefined });
});

test('auditActor: session, then login body username, then anonymous', () => {
  assert.equal(auditActor({ session: { username: 'admin' }, path: '/api/users' }), 'admin');
  assert.equal(auditActor({ session: {}, path: '/login', body: { username: 'eve' } }), 'eve');
  assert.equal(auditActor({ session: {}, path: '/api/servers', body: {} }), 'anonymous');
});

test('buildAuditEntry maps status→outcome and never includes body', () => {
  const req = { path: '/api/servers/s1/instances/web/action', method: 'POST', session: { role: 'viewer' }, body: { secret: 'nope' } };
  const entry = buildAuditEntry(req, { statusCode: 403 }, 'viewer1', classifyAudit('POST', req.path));
  assert.equal(entry.outcome, 'failure');
  assert.equal(entry.status, 403);
  assert.equal(entry.username, 'viewer1');
  assert.equal(entry.role, 'viewer');
  assert.equal(entry.action, 'instance.action');
  assert.equal(entry.path, '/api/servers/s1/instances/web/action');
  assert.equal('body' in entry, false);
  const ok = buildAuditEntry({ path: '/x', method: 'POST', session: null }, { statusCode: 200 }, 'a', { type: 'api', action: 'x' });
  assert.equal(ok.outcome, 'success');
  assert.equal(ok.role, null);
});

test('classifyAudit recognizes an approved Jarvis action as an instance-create event', () => {
  const result = classifyAudit('POST', '/api/assistant/actions/abc123/approve');
  assert.equal(result.type, 'instance');
  assert.equal(result.action, 'instance.create.viaJarvis');
  assert.equal(result.resource, 'abc123');
});
