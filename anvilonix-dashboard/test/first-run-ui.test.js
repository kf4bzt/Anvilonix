import test from 'node:test';
import assert from 'node:assert/strict';
import {needsFirstRun,renderFirstRun,renderChecklist,trustCommands,groupFingerprint,integrationRows,firstRunUI} from '../public/workspace/first-run-ui.js';

const PEM='-----BEGIN CERTIFICATE-----\nMIIBabc\n-----END CERTIFICATE-----\n';
const fp='ab'.repeat(32);
const snap=(servers,extra={})=>({capabilities:{native:true},fleet:{status:'connected',data:servers},backups:{status:'connected'},monitoring:{status:'unavailable'},deployments:{status:'unconfigured'},...extra});

test('the first run shows only to administrators with native tools and a known, empty fleet',()=>{
 assert.equal(needsFirstRun(snap([]),false),true);
 assert.equal(needsFirstRun(snap([]),true),false);
 assert.equal(needsFirstRun(snap([{id:'a'}]),false),false);
 assert.equal(needsFirstRun({...snap([]),fleet:{status:'unavailable',data:null}},false),false,'an outage is not a fresh install');
 assert.equal(needsFirstRun({...snap([]),capabilities:{native:false}},false),false);
});

test('trust commands write the certificate with a quoted heredoc and name it',()=>{
 const c=trustCommands(PEM);
 assert.match(c,/^cat > anvilonix-control.crt <<'CERT'\n-----BEGIN CERTIFICATE-----\nMIIBabc\n-----END CERTIFICATE-----\nCERT\n/);
 assert.match(c,/incus config trust add-certificate anvilonix-control.crt --name anvilonix-control$/);
 assert.equal(groupFingerprint('abcdef'),'ab:cd:ef');
});

test('the setup page walks through trust, connect, check, apps and next steps',()=>{
 const html=renderFirstRun({snapshot:snap([]),cert:{data:{pem:PEM,fingerprint:fp,subject:'CN=anvilonix-control',validTo:'2036-11-17T00:00:00Z'}}});
 for(const n of [1,2,3,4,5])assert.match(html,new RegExp(`data-first-run-step="${n}"`));
 assert.match(html,/incus config trust add-certificate/);
 assert.match(html,/incus info \| grep certificate_fingerprint/);
 assert.match(html,/data-connect>/);
 assert.match(html,new RegExp(groupFingerprint(fp)));
 assert.ok(!/PRIVATE KEY/.test(html));
 assert.match(html,/Reading Control|data-first-run-copy/);
 assert.match(renderFirstRun({snapshot:snap([]),cert:{error:'<b>no cert</b>'}}),/&lt;b&gt;no cert&lt;\/b&gt;.*data-first-run-cert-retry/s);
 assert.match(renderFirstRun({snapshot:snap([]),cert:{}}),/Reading Control/);
});

test('optional apps report linked, failing and not-added apps',()=>{
 const rows=integrationRows(snap([],{hostUpdates:{status:'unconfigured'}}));
 assert.match(rows,/data-integration="backups"><span class="pill good">Connected/);
 assert.match(rows,/data-integration="monitoring"><span class="pill bad">Unavailable.*not answering/);
 assert.match(rows,/data-integration="deploy"><span class="pill ">Not added.*\.\/init\.sh deploy/);
 assert.match(rows,/data-integration="hosts"><span class="pill ">Not added/);
});

test('after the first connection a dismissible checklist offers Connection Doctor per server',()=>{
 const html=renderChecklist({snapshot:snap([{id:'lab',name:'<Lab>',reachable:true,total:3}])});
 assert.match(html,/data-connection-doctor="lab"/);assert.match(html,/&lt;Lab&gt;/);assert.match(html,/data-first-run-dismiss/);
 const store=new Map(),storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 const ui=firstRunUI({api:async()=>({}),refresh(){},notice(){},storage});
 assert.match(ui.checklist(snap([{id:'lab',name:'Lab'}])),/Finish setting up/);
 store.set('anvilonix.firstRun.dismissed','1');assert.equal(ui.checklist(snap([{id:'lab',name:'Lab'}])),'');
 ui.reopen();assert.match(ui.checklist(snap([{id:'lab',name:'Lab'}])),/Finish setting up/);
 const broken=firstRunUI({api:async()=>({}),refresh(){},notice(){},storage:{getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}}});
 assert.match(broken.checklist(snap([{id:'lab',name:'Lab'}])),/Finish setting up/,'blocked storage still shows the checklist');
});

test('the certificate is read once and a failure is shown with a retry',async()=>{
 let calls=0,renders=0;
 const ui=firstRunUI({api:async p=>{calls++;assert.equal(p,'/api/workspace/client-certificate');throw new Error('Control is not answering');},refresh(){renders++;},notice(){},storage:null});
 assert.match(ui.render(snap([])),/Reading Control/);
 await new Promise(r=>setTimeout(r,0));
 assert.equal(renders,1);const html=ui.render(snap([]));assert.match(html,/Control is not answering/);assert.equal(calls,1);
});
