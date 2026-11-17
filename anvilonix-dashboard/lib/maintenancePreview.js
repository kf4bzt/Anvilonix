import {readTopology} from './topology.js';
import {topologyDependencies} from '../public/workspace/topologyGraph.js';
import {mapTopologyAlerts,alertContextFreshness} from '../public/workspace/topologyAlertContext.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const supported=new Set(['host','instance','network','pool']);
const project=n=>({id:n.id,name:n.label,type:n.type,known:n.known,status:n.data.status||'Unknown',location:n.data.location||null});
const validName=n=>typeof n==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(n)&&!n.includes('..');
export function maintenanceOptions(query={}){
 if(typeof query.nodeId!=='string'||query.nodeId.length>2000||!/^(host:|inst:|net:|pool:|iface:)/.test(query.nodeId)||/[\u0000-\u001f\u007f]/.test(query.nodeId))fail('Select a host, workload, network or storage pool.');
 if(query.includeInferred!==undefined&&!['true','false'].includes(query.includeInferred))fail('Select a valid inference option.');
 return{nodeId:query.nodeId,includeInferred:query.includeInferred==='true'};
}
export async function readMaintenancePreview(control,serverId,options,now=Date.now()){
 return buildMaintenancePreview(await readTopology(control,serverId),options,now);
}
export function buildMaintenancePreview(graph,{nodeId,includeInferred=false},now=Date.now()){
 const target=graph.nodes.find(n=>n.id===nodeId);
 if(!target){const missing=Object.values(graph.sources).some(s=>s.status!=='available');fail(missing?'Resource presence is unknown because topology coverage is incomplete. Refresh and select it again.':'Resource is no longer present. Refresh the topology.',missing?503:404);}
 if(!supported.has(target.type))fail('Maintenance previews support hosts, workloads, networks and storage pools.');
 const deps=topologyDependencies(graph,nodeId,{includeInferred}),byId=new Map(graph.nodes.map(n=>[n.id,n]));
 // Reject exceptionally deep plans rather than returning a silently cut impact set.
 if([...deps.prerequisites,...deps.dependents].reduce((n,r)=>n+r.path.length,0)>2000)fail('Maintenance evidence paths are too complex to display. Select a narrower target.',502);
 const relationship=r=>({...project(r.node),evidence:r.kind,steps:r.depth,path:r.path.map(e=>({from:byId.get(e.source).label,to:byId.get(e.target).label,relationship:e.label,evidence:e.kind}))});
 const related=[target,...deps.prerequisites.map(r=>r.node),...deps.dependents.map(r=>r.node)],unknown=[...new Map(related.filter(n=>!n.known).map(n=>[n.id,project(n)])).values()];
 const workloads=[target,...deps.dependents.map(r=>r.node)].filter(n=>n.type==='instance').map(n=>({...project(n),canReviewMove:graph.clusterEnabled===true&&n.known&&validName(n.label)}));
 const unknownPlacement=target.type==='host'?graph.nodes.filter(n=>n.type==='instance'&&n.placementUnknown).map(project):[];
 const incompleteSources=Object.entries(graph.sources).filter(([,s])=>s.status!=='available').map(([name,s])=>({name,status:s.status}));
 const alerts=mapTopologyAlerts(graph,graph.alerts),affected=new Set([target.id,...deps.dependents.map(r=>r.id)]),upstream=new Set(deps.prerequisites.map(r=>r.id));
 const uncertainties=[
  'Dependency reachability does not predict an outage. Application health, redundancy, failover and cluster quorum have not been verified.',
  'External services, undeclared dependencies and relationships across connections may be missing.',
  'Recovery readiness is unassessed. Review backup age and verify a usable restore procedure separately.',
  'Destination capacity, device compatibility, shared storage and migration feasibility are unassessed.',
  ...graph.warnings,
 ];
 if(incompleteSources.length)uncertainties.push('Some topology sources are incomplete; potential impact may be understated.');
 if(unknown.length)uncertainties.push('Some referenced resources have unconfirmed live details.');
 if(unknownPlacement.length)uncertainties.push('Workloads with unknown host placement cannot be included reliably in this host preview.');
 if(includeInferred)uncertainties.push('Inferred address matches are included; they do not establish application reachability.');
 const snapshotTime=Date.parse(graph.generatedAt),snapshotFreshness=!Number.isFinite(snapshotTime)||snapshotTime>now+60000?'unknown':now-snapshotTime>180000?'stale':'recent';
 if(snapshotFreshness!=='recent')uncertainties.push('The topology snapshot is stale or its timestamp cannot be trusted.');
 let action=null;
 // These are navigation hints only. Existing reviews re-read membership, identity,
 // destination choices and connection binding; this preview authorizes no writes.
 if(graph.clusterEnabled===true&&target.known&&validName(target.label)){
  if(target.type==='instance')action={kind:'move',name:target.label};
  if(target.type==='host'&&target.id!=='host:standalone'&&target.data.status==='Online')action={kind:'evacuate',name:target.label};
 }
 return{schemaVersion:1,readOnly:true,generatedAt:new Date(now).toISOString(),snapshotAt:graph.generatedAt,snapshotFreshness,includeInferred,target:project(target),
  loadedInventoryComplete:!incompleteSources.length&&!unknown.length&&!unknownPlacement.length,
  prerequisites:deps.prerequisites.map(relationship),dependents:deps.dependents.map(relationship),workloads,unknownResources:unknown,unknownPlacement,incompleteSources,
  alerts:{status:graph.alerts.status,freshness:alertContextFreshness(graph.alerts,now),affected:alerts.mapped.filter(a=>affected.has(a.nodeId)),upstream:alerts.mapped.filter(a=>upstream.has(a.nodeId)),environment:alerts.environment,unmatched:alerts.unmatched},
  recovery:{status:'unassessed'},uncertainties,action,
  checklist:[{phase:'Prepare',items:['Agree on a maintenance window and notify affected service owners.','Record intended workload states and host placement.','Check recovery points and verify a usable restore procedure.','Verify independent host access, migration compatibility and destination capacity.']},
   {phase:'Perform',items:['Refresh this preview immediately before maintenance.','Open the existing migration or evacuation review separately; confirm its current targets and intended effect.','Pause and reassess if observations differ from the preview.']},
   {phase:'Verify',items:['Confirm workloads return to their intended baseline.','Test application URLs, network paths and dependent services from a client.','Review alerts, consoles and backup scheduling; record dependency gaps.']}],
 };
}
