import test from 'node:test';
import assert from 'node:assert/strict';
import {audit,controlRoutes,evidence,fragment} from '../parity-audit.mjs';

const control=[['incus-control/routes/x.js',`
  router.get('/api/servers/:serverId/instances/:name/drill-checks', admin, h);
  router.post('/api/servers/:serverId/images/prune', h);
  router.get('/api/servers/:serverId/images/local', h);
  router.get('/api/servers/:serverId/loadbalancers', h);
  router.delete('/api/servers/:serverId/instances/:name', h);
  for (const action of ['evacuate']) router.post(\`/api/servers/:serverId/cluster/members/:member/\${action}\`, h);
  app.get('/metrics', h);
`]];

test('control routes are normalised, templated segments become parameters, duplicates collapse',()=>{
 const rows=controlRoutes([...control,...control]);
 assert.equal(rows.length,7);
 assert.ok(rows.some(r=>r.method==='POST'&&r.path==='/api/servers/:x/cluster/members/:x/:x'));
});

test('fragments use the static tail after the last parameter',()=>{
 assert.equal(fragment('/api/servers/:x/instances/:x/drill-checks'),'/drill-checks');
 assert.equal(fragment('/api/servers/:x/instances/:x'),'/instances/:x');
 assert.equal(fragment('/metrics'),'/metrics');
 assert.equal(fragment('/api/servers/:x/images/local'),'/images/local');
});

test('evidence accepts helper-built paths and quoted multi-segment fragments but not bare field names',()=>{
 const route=path=>({path});
 assert.ok(evidence(route('/api/servers/:x/instances/:x/drill-checks'),"control.request(`:x/drill-checks`)"));
 assert.ok(evidence(route('/api/servers/:x/images/local'),"const paths=['resources','images/local'];"));
 assert.ok(!evidence(route('/api/servers/:x/loadbalancers'),"for(const key of ['instances','loadbalancers'])"));
 assert.ok(!evidence(route('/api/servers/:x/instances/:x/drill-checks'),"'/drill-checks-old'"));
});

test('the audit separates evidence, allowlisted routes, gaps and stale allowlist entries',()=>{
 const dashboard=[['anvilonix-dashboard/lib/a.js',`
  router.post('/servers/:serverId/images/prune',h); // the Dashboard's own route is not evidence
  control.request(\`\${path(s,n)}/drill-checks\`);
  control.request(\`/api/servers/\${enc(s)}/instances/\${enc(n)}\`,{method:'DELETE'});
  control.request('/metrics');
 `]];
 const r=audit({control,dashboard,allowlist:{'GET /api/servers/:x/loadbalancers':'Port planned','GET /metrics':'Machine endpoint','GET /gone':'old'}});
 assert.deepEqual(r.covered.map(x=>x.key).sort(),['DELETE /api/servers/:x/instances/:x','GET /api/servers/:x/instances/:x/drill-checks','GET /metrics']);
 assert.deepEqual(r.allowed.map(x=>x.key),['GET /api/servers/:x/loadbalancers']);
 assert.deepEqual(r.gaps.map(x=>x.key).sort(),['GET /api/servers/:x/images/local','POST /api/servers/:x/cluster/members/:x/:x','POST /api/servers/:x/images/prune']);
 assert.deepEqual(r.staleAllowlist.sort(),['GET /gone','GET /metrics']);
});

test('the reverse audit finds Dashboard calls with no Control route, including helper-built paths',async()=>{
 const {reverseAudit,dashboardCalls}=await import('../parity-audit.mjs');
 const dashboard=[['lib/a.js',`
  router.get('/servers/:serverId/own-route',h); // the Dashboard's own route is not a call
  control.request(\`\${bridgePath(s)}/options\`);
  control.request(\`\${path(s)}/network-bridges\`);
  control.request('/api/workspace/x'); // local
  control.request(\`\${path(s)}/snapshot-policy/preview\`);
 `]];
 assert.deepEqual([...dashboardCalls(dashboard).keys()].sort(),['/network-bridges','/options','/snapshot-policy/preview']);
 const controlCode=[['routes/s.js',"const policyPath = '/api/servers/:serverId/instances/:name/snapshot-policy';\nrouter.post(`${policyPath}/preview`,h);\nrouter.get('/api/x/options',h);"]];
 const r=reverseAudit({controlCode,dashboard,allowlist:{'/gone':'old'}});
 assert.deepEqual(r.gaps.map(g=>g.fragment),['/network-bridges']);
 assert.deepEqual(r.stale,['/gone']);
 const allowed=reverseAudit({controlCode,dashboard,allowlist:{'/network-bridges':'missing'}});
 assert.deepEqual([allowed.gaps.length,allowed.allowed.map(a=>a.fragment)],[0,['/network-bridges']]);
});
