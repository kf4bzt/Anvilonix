import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAuditable, classifyAudit, auditActor, buildAuditEntry, classifyJarvisAction } from '../lib/auditLog.js';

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

test('classifyAudit falls back to an unresolved Jarvis event when the ticket kind is unknown', () => {
  const result = classifyAudit('POST', '/api/assistant/actions/abc123/approve');
  assert.equal(result.type, 'assistant');
  assert.equal(result.action, 'jarvis.action.unresolved');
  assert.equal(result.resource, 'abc123');
});

test('classifyJarvisAction maps each pending-action ticket kind to its real audit event', () => {
  assert.deepEqual(
    classifyJarvisAction({ kind: 'create_snapshot', instance: 'web', serverId: 's1' }),
    { type: 'snapshot', action: 'snapshot.create.viaJarvis', resource: 'web', serverId: 's1' },
  );
  assert.equal(classifyJarvisAction({ kind: 'delete_snapshot', instance: 'web', serverId: 's1' }).action, 'snapshot.delete.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'restore_snapshot', instance: 'web', serverId: 's1' }).action, 'snapshot.restore.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'start_instance', instance: 'web', serverId: 's1' }).action, 'instance.action.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'delete_instance', instance: 'web', serverId: 's1' }).action, 'instance.delete.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'set_instance_profiles', instance: 'web', serverId: 's1' }).action, 'instance.profiles.viaJarvis');
  assert.deepEqual(
    classifyJarvisAction({ kind: 'create_network', spec: { name: 'net0' }, serverId: 's1' }),
    { type: 'resource', action: 'resource.networks.create.viaJarvis', resource: 'net0', serverId: 's1' },
  );
  assert.equal(classifyJarvisAction({ kind: 'create_storage_pool', spec: { name: 'pool0' }, serverId: 's1' }).action, 'resource.storage-pools.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'create_profile', spec: { name: 'prof0' }, serverId: 's1' }).action, 'resource.profiles.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'move_instance', instance: 'web', serverId: 's1' }).action, 'instance.move.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'evacuate_member', member: 'node-b', serverId: 's1' }).action, 'cluster.member.evacuate.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'restore_member', member: 'node-b', serverId: 's1' }).action, 'cluster.member.restore.viaJarvis');
  assert.deepEqual(
    classifyJarvisAction({ kind: 'create_instance', spec: { name: 'web2' }, serverId: 's1' }),
    { type: 'instance', action: 'instance.create.viaJarvis', resource: 'web2', serverId: 's1' },
  );
});

test('classifyJarvisAction attributes .viaGitOps for the six kinds GitOps can produce, when data.via is "gitops"', () => {
  assert.equal(classifyJarvisAction({ kind: 'create_instance', spec: { name: 'web2' }, serverId: 's1', via: 'gitops' }).action, 'instance.create.viaGitOps');
  assert.equal(classifyJarvisAction({ kind: 'create_profile', spec: { name: 'prof0' }, serverId: 's1', via: 'gitops' }).action, 'resource.profiles.create.viaGitOps');
  assert.equal(classifyJarvisAction({ kind: 'update_instance_config', instance: 'web', serverId: 's1', via: 'gitops' }).action, 'instance.config.viaGitOps');
  assert.equal(classifyJarvisAction({ kind: 'delete_instance', instance: 'web', serverId: 's1', via: 'gitops' }).action, 'instance.delete.viaGitOps');
  assert.equal(classifyJarvisAction({ kind: 'create_network', spec: { name: 'net0' }, serverId: 's1', via: 'gitops' }).action, 'resource.networks.create.viaGitOps');
  assert.equal(classifyJarvisAction({ kind: 'create_storage_pool', spec: { name: 'pool0' }, serverId: 's1', via: 'gitops' }).action, 'resource.storage-pools.create.viaGitOps');
});

test('classifyJarvisAction still returns the Jarvis label for create_network/create_storage_pool when via is absent', () => {
  assert.equal(classifyJarvisAction({ kind: 'create_network', spec: { name: 'net0' }, serverId: 's1' }).action, 'resource.networks.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'create_storage_pool', spec: { name: 'pool0' }, serverId: 's1' }).action, 'resource.storage-pools.create.viaJarvis');
});

test('classifyJarvisAction attributes .autoGitOps for update_instance_config when via is "gitops-auto"', () => {
  assert.equal(classifyJarvisAction({ kind: 'update_instance_config', instance: 'web', serverId: 's1', via: 'gitops-auto' }).action, 'instance.config.autoGitOps');
});

test('classifyJarvisAction has no actionAutoGitOps entry for any other kind — via:"gitops-auto" cannot leak onto them', () => {
  assert.equal(classifyJarvisAction({ kind: 'create_instance', spec: { name: 'web2' }, serverId: 's1', via: 'gitops-auto' }).action, 'instance.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'delete_instance', instance: 'web', serverId: 's1', via: 'gitops-auto' }).action, 'instance.delete.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'create_profile', spec: { name: 'prof0' }, serverId: 's1', via: 'gitops-auto' }).action, 'resource.profiles.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'create_network', spec: { name: 'net0' }, serverId: 's1', via: 'gitops-auto' }).action, 'resource.networks.create.viaJarvis');
  assert.equal(classifyJarvisAction({ kind: 'create_storage_pool', spec: { name: 'pool0' }, serverId: 's1', via: 'gitops-auto' }).action, 'resource.storage-pools.create.viaJarvis');
});

test('classifyJarvisAction ignores via:"gitops" for a kind GitOps never produces, staying on the Jarvis label', () => {
  assert.equal(classifyJarvisAction({ kind: 'create_snapshot', instance: 'web', serverId: 's1', via: 'gitops' }).action, 'snapshot.create.viaJarvis');
});

test('classifyJarvisAction defaults to the Jarvis label when data.via is absent (existing tickets never set it)', () => {
  assert.equal(classifyJarvisAction({ kind: 'create_instance', spec: { name: 'web2' }, serverId: 's1' }).action, 'instance.create.viaJarvis');
});

test('buildAuditEntry prefers req.jarvisAudit over the path-based classification', () => {
  const req = { path: '/api/assistant/actions/abc123/approve', method: 'POST', session: { role: 'operator' }, jarvisAudit: { type: 'snapshot', action: 'snapshot.delete.viaJarvis', resource: 'web', serverId: 's1' } };
  const entry = buildAuditEntry(req, { statusCode: 200 }, 'op1', classifyAudit('POST', req.path));
  assert.equal(entry.type, 'snapshot');
  assert.equal(entry.action, 'snapshot.delete.viaJarvis');
  assert.equal(entry.resource, 'web');
  assert.equal(entry.serverId, 's1');
});

test('settings changed through the Dashboard get names for the activity log', () => {
  const c = (m, p) => { const x = classifyAudit(m, p); return [x.type, x.action, x.resource]; };
  assert.deepEqual(c('PUT', '/api/alert-config'), ['alerts', 'alerts.config.update', undefined]);
  assert.deepEqual(c('POST', '/api/alerts/lab%3Aserver-unreachable%3Alab/ack'), ['alerts', 'alerts.ack', 'lab:server-unreachable:lab']);
  assert.deepEqual(c('POST', '/api/alerts/%E0%A4%A/ack'), ['alerts', 'alerts.ack', '%E0%A4%A'], 'a malformed escape is kept as it is');
  assert.deepEqual(c('POST', '/api/tokens'), ['token', 'token.create', undefined]);
  assert.deepEqual(c('DELETE', '/api/tokens/abcdef012345'), ['token', 'token.revoke', 'abcdef012345']);
  assert.deepEqual(c('POST', '/api/maintenance/w1/end'), ['maintenance', 'maintenance.end', 'w1']);
  assert.deepEqual(c('POST', '/api/push/devices'), ['push', 'push.device.save', undefined]);
  assert.deepEqual(c('POST', '/api/push/devices/0123456789abcdef/test'), ['push', 'push.device.test', '0123456789abcdef']);
  assert.deepEqual(c('DELETE', '/api/push/devices/0123456789abcdef'), ['push', 'push.device.remove', '0123456789abcdef']);
  assert.deepEqual(c('PUT', '/api/me/password'), ['auth', 'auth.password', undefined]);
  assert.deepEqual(c('POST', '/api/me/2fa/disable'), ['auth', 'auth.2fa.disable', undefined]);
  assert.deepEqual(c('POST', '/api/notifications'), ['alerts', 'notification.send', undefined]);
});
