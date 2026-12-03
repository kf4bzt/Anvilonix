import {createHash} from 'node:crypto';
import {buildMaintenancePlan} from './maintenancePlan.js';
import {maintenanceServerIdentity} from './maintenanceVerification.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
export function baselineInput(input={}){
 // eslint-disable-next-line no-control-regex -- reject control characters in the selected resource id
 if(typeof input.nodeId!=='string'||input.nodeId.length>1024||!/^(host|inst|net|pool|iface):.+/.test(input.nodeId)||/[\u0000-\u001f\u007f]/.test(input.nodeId)||typeof input.includeInferred!=='boolean')fail('Select a maintenance resource and a valid inference option.');
 if(typeof input.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(input.requestId))fail('Supply a valid record request ID.');
 if(typeof input.confirmName!=='string'||input.confirmName.length>300||typeof input.note!=='string'||input.note.length>500)fail('Confirm the target name and supply notes up to 500 characters.');
 const preparation=input.preparation;if(!preparation||['window','recovery','access'].some(k=>typeof preparation[k]!=='boolean'))fail('Supply the three preparation checks.');
 return{nodeId:input.nodeId,includeInferred:input.includeInferred,requestId:input.requestId,confirmName:input.confirmName,note:input.note.trim(),preparation:Object.fromEntries(['window','recovery','access'].map(k=>[k,preparation[k]]))};
}
export async function recordMaintenanceBaseline({snapshot,server,username,input,store}){
 for(const key of ['instances','networks','pools','members','services','loadbalancers','forwards'])if(!Array.isArray(snapshot[key])||snapshot[key].length>300)fail('Maintenance inventory is too large to record.',413);
 const plan=buildMaintenancePlan({snapshot,nodeId:input.nodeId,includeInferred:input.includeInferred});
 if(plan.target.name!==input.confirmName)fail('The target name changed or does not match. Refresh and confirm it again.',409);
 if(plan.workloads.length>300||plan.dependents.length>300||plan.dependents.reduce((n,r)=>n+r.path.length,0)>1000)fail('Maintenance scope is too large to record. Select a narrower target.',413);
 const scopeIssues=[...Object.entries(snapshot.sources).filter(([,s])=>s.status!=='available').map(([k])=>`${k}: coverage incomplete`),...(!plan.loadedInventoryComplete?['Baseline dependency scope has unresolved details or unknown placement.']:[]),...(snapshot.clusterEnabled!==false&&plan.workloads.some(w=>!w.location)?['Captured workload placement is unreported; baseline scope is incomplete.']:[])];
 const target={...plan.target,baselineStatus:plan.target.type==='host'?snapshot.members.find(m=>m.name===plan.target.name)?.status||null:plan.target.type==='pool'?snapshot.pools.find(p=>p.name===plan.target.name)?.status||null:plan.target.type==='network'?snapshot.networks.find(n=>n.name===plan.target.name)?.status||null:plan.target.baselineStatus};
 const identity=maintenanceServerIdentity(server),requestDigest=createHash('sha256').update(JSON.stringify({...input,identity})).digest('hex');
 return store.startMaintenanceRun({serverId:server.id,serverName:server.name,serverIdentity:identity,username,action:'baseline',target,
  workloads:plan.workloads.map(w=>{const i=snapshot.instances.find(i=>i.name===w.name);return{...w,createdAt:i?.createdAt||null,instanceType:i?.type||null,uuid:i?.uuid||null};}),dependents:plan.dependents,
  clusterEnabled:snapshot.clusterEnabled,snapshotAt:snapshot.generatedAt,includeInferred:input.includeInferred,scopeIssues,reviewedAt:snapshot.generatedAt,validatedAt:snapshot.generatedAt,requestId:input.requestId,requestDigest,
  notes:{checks:{applications:false,console:false,owners:false},preparation:input.preparation,note:input.note,updatedBy:username,updatedAt:new Date().toISOString()}});
}
