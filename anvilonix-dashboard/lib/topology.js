import {buildTopologyGraph} from '../public/workspace/topologyGraph.js';
const text=(v,n=300)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,n):'';
const date=v=>Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
const unavailable={status:'unavailable',items:[],evaluatedAt:null,completedAt:null};
export async function readTopology(control,serverId){
 const base='/api/servers/'+encodeURIComponent(serverId)+'/topology';
 const [snapshot,alerts]=await Promise.all([control.request(base,{timeoutMs:20000}),control.request(base+'/alert-context',{timeoutMs:10000}).catch(()=>unavailable)]);
 if(!snapshot||snapshot.schemaVersion!==1)throw Object.assign(new Error('Topology response is unsupported'),{statusCode:502,expose:true});
 // Bound work before the graph builder's address matching. Never truncate a graph silently.
 for(const key of ['instances','networks','pools','members','loadbalancers','forwards','services']){
  if(!Array.isArray(snapshot[key])||snapshot[key].length>300)throw Object.assign(new Error('Topology inventory is unsupported or too large to display'),{statusCode:502,expose:true});
 }
 let references=0;
 for(const [key,fields] of [['instances',['storage','nics','addresses']],['services',['dependsOn']],['loadbalancers',['backends']]])for(const item of snapshot[key]){
  if(!item||typeof item!=='object')throw new Error('Invalid topology item');
  for(const field of fields){if(item[field]!==undefined&&!Array.isArray(item[field]))throw new Error('Invalid topology references');references+=(item[field]||[]).length;}
 }
 for(const lb of snapshot.loadbalancers)for(const backend of lb.backends||[]){if(!Array.isArray(backend.targets))throw new Error('Invalid topology targets');references+=backend.targets.length;}
 if(references>2000)throw Object.assign(new Error('Topology has too many references to display'),{statusCode:502,expose:true});
 const graph=buildTopologyGraph(snapshot);
 if(graph.nodes.length>500||graph.edges.length>2000)throw Object.assign(new Error('Topology is too large to display'),{statusCode:502,expose:true});
 const fields=['name','type','status','driver','network','ipv4','location','createdAt'];
 graph.nodes=graph.nodes.map(n=>({id:text(n.id,2000),type:text(n.type,40),label:text(n.label),sublabel:text(n.sublabel),known:!!n.known,placementUnknown:!!n.placementUnknown,data:Object.fromEntries(fields.filter(k=>typeof n.data?.[k]==='string').map(k=>[k,text(n.data[k])]))}));
 graph.edges=graph.edges.map(e=>({id:text(e.id,8000),source:text(e.source,2000),target:text(e.target,2000),type:text(e.type,40),kind:e.kind,label:text(e.label),evidence:e.evidence.map(v=>text(v,500))}));
 const ids=new Set(graph.nodes.map(n=>n.id));
 if(ids.size!==graph.nodes.length||graph.edges.some(e=>!ids.has(e.source)||!ids.has(e.target)))throw new Error('Invalid topology identifiers');
 const sourceKeys=['connection','instances','networks','pools','server','cluster','services','loadbalancers','members','forwards'];
 graph.sources=Object.fromEntries(sourceKeys.filter(k=>k!=='members'||snapshot.clusterEnabled!==false).map(k=>{const v=snapshot.sources?.[k];return[k,{status:['available','partial','unavailable'].includes(v?.status)?v.status:'unavailable',checkedAt:date(v?.checkedAt)}];}));
 graph.clusterEnabled=typeof snapshot.clusterEnabled==='boolean'?snapshot.clusterEnabled:null;
 graph.generatedAt=date(snapshot.generatedAt);
 graph.warnings=graph.warnings.map(v=>text(v,500));
 const context=alerts&&['available','partial','unavailable'].includes(alerts.status)?alerts:unavailable;
 graph.alerts={status:context.status,evaluatedAt:date(context.evaluatedAt),completedAt:date(context.completedAt),items:(Array.isArray(context.items)?context.items:[]).slice(0,1000).map(a=>({key:text(a.key,600),rule:text(a.rule,100),subject:text(a.subject),severity:['critical','warning','info'].includes(a.severity)?a.severity:'info',title:text(a.title),firstSeen:date(a.firstSeen),lastSeen:date(a.lastSeen)}))};
 if(context.items?.length>1000)graph.alerts.status='partial';
 return graph;
}
