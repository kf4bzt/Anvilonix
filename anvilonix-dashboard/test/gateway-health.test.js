import test from 'node:test';
import assert from 'node:assert/strict';
import {routeHealth} from '../public/workspace/gateway-health.js';
const now=Date.parse('2026-10-16T20:00:00Z');
const route={id:'web',enabled:true,hostname:'web.example.com',tls:'public'};
const check={status:'responding',httpStatus:200,checkedAt:new Date(now).toISOString(),certificate:{verified:true,expiresAt:new Date(now+60*86400000).toISOString()}};
test('disabled and unapplied routes cannot be checked and ignore previous results',()=>{
 assert.equal(routeHealth({...route,enabled:false},[route],check,now).eligible,false);
 assert.equal(routeHealth({...route,hostname:'other.example.com'},[route],check,now).label,'Apply draft first');
 assert.equal(routeHealth(route,[route],null,now).label,'Not checked');
});
test('HTTP authentication challenges are distinct from failures and application readiness',()=>{
 for(const httpStatus of [401,403])assert.equal(routeHealth(route,[route],{...check,status:'http-error',httpStatus},now).label,httpStatus===401?'Authentication required':'Access restricted');
 assert.equal(routeHealth(route,[route],{...check,status:'http-error',httpStatus:502},now).label,'HTTP 502');
 assert.equal(routeHealth(route,[route],{status:'unavailable',checkedAt:check.checkedAt},now).label,'Connection failed');
 assert.equal(routeHealth(route,[route],check,now).label,'Responding');
});
test('expiry warnings start at 30 days and stale responses lose their good status',()=>{
 assert.equal(routeHealth(route,[route],check,now).certificateWarning,false);
 assert.equal(routeHealth(route,[route],check,now).certificateVerified,true);
 const soon={...check,certificate:{verified:true,expiresAt:new Date(now+30*86400000).toISOString()}};
 assert.equal(routeHealth(route,[route],soon,now).certificateWarning,true);
 assert.equal(routeHealth(route,[route],soon,now+31*86400000).certificate,'Certificate expired');
 const stale=routeHealth(route,[route],check,now+300001);assert.equal(stale.stale,true);assert.equal(stale.tone,'warn');
});
test('HTTP routes and unavailable certificate evidence are explicit',()=>{
 assert.equal(routeHealth({...route,tls:'http'},[{...route,tls:'http'}],check,now).certificate,'HTTP · no certificate');
 assert.equal(routeHealth(route,[route],{...check,certificate:undefined},now).certificate,'Certificate not verified');
 assert.equal(routeHealth(route,[route],{...check,certificate:undefined},now).certificateVerified,false);
});
