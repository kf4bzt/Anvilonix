const number=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const text=v=>typeof v==='string'?v.slice(0,300):null;
const array=v=>Array.isArray(v)?v:[];
const fields=(v,strings,numbers)=>Object.fromEntries([...strings.map(k=>[k,text(v[k])]),...numbers.map(k=>[k,number(v[k])])]);
export function monitoringView(state,now=Date.now()) {
 const s=state?.snapshot;if(!s||!Array.isArray(s.nodes))throw new Error('Monitoring has no node sample');
 for(const key of ['nodes','workloads','storage']){const ids=array(s[key]).map(v=>v?.id);if(ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length)throw new Error('Invalid monitoring identity');}
 const generated=Date.parse(s.generatedAt),success=Date.parse(state.lastSuccess),poll=number(state.pollSeconds),freshnessSeconds=Math.max(90,Math.min(300,poll||15)*3);
 const clockSkew=[generated,success].some(t=>Number.isFinite(t)&&t>now+30000);
 const stale=!!state.error||clockSkew||![generated,success].every(t=>Number.isFinite(t)&&now-t<=freshnessSeconds*1000);
 return {generatedAt:text(s.generatedAt),lastSuccess:text(state.lastSuccess),stale,clockSkew,collectionFailed:!!state.error,freshnessSeconds,pollSeconds:poll,demo:state.demo===true,
 servers:array(s.servers).map(v=>({...fields(v,['id','name'],[]),collectionErrorCount:array(v.errors).length})),
 nodes:array(s.nodes).filter(v=>typeof v.id==='string').map(v=>({...fields(v,['id','name','serverId','serverName','status','hostCollector'],['cpuTotal','cpuPercent','cpuAllocated','memoryUsed','memoryTotal','memoryAllocated','workloadCount','sharedCpuWorkloads','unlimitedMemoryWorkloads']),hostMetrics:v.hostMetrics?{...fields(v.hostMetrics,[],['cpuPercent','ioWaitPercent','memoryAvailableBytes','cpuPressure','memoryPressure','ioPressure']),disks:array(v.hostMetrics.disks).slice(0,32).map(d=>fields(d,['name'],['awaitMs','busyPercent','inFlight']))}:null,filesystems:array(v.filesystems).slice(0,100).map(f=>fields(f,['path'],['used','total','available']))})),
 workloads:array(s.workloads).filter(v=>typeof v.id==='string').map(v=>fields(v,['id','name','node','nodeId','project','kind','status','pool','sampledAt'],['cpuCoresUsed','cpuPercent','cpuAllocated','memoryUsed','memoryAllocated','diskUsed','diskAllocated'])),
 storage:array(s.storage).filter(v=>typeof v.id==='string').map(v=>({...fields(v,['id','name','serverName','node','nodeId','driver','status','volumeStatus'],['used','total']),shared:v.shared===true,volumeCount:array(v.volumes).length,volumes:array(v.volumes).slice(0,1000).map(x=>fields(x,['name','project','type','node','workload'],['used','capacity']))})),
 };
}
