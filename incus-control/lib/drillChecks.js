// Read-only checks inside a restore-drill copy. Only instances that Anvilonix restored
// as a drill (prefix, label, UUID) and that have every non-root device masked qualify,
// so these fixed commands can never run in a production workload.
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
export const DRILL_ID=/^drill-[a-f0-9]{16}$/;
export const DRILL_LABEL='user.anvilonix.drill';
const INIT_STATES=new Set(['initializing','starting','running','degraded','maintenance','stopping','offline','unknown']);
const UNIT=/^[A-Za-z0-9@._:\\-]{1,256}$/;
const commands={probe:['uname','-s'],init:['systemctl','is-system-running'],failed:['systemctl','list-units','--state=failed','--no-legend','--plain'],tcp:['cat','/proc/net/tcp'],tcp6:['cat','/proc/net/tcp6'],uptime:['cat','/proc/uptime']};

export function drillIsolated(instance){
 const devices=instance?.expanded_devices;if(!devices||typeof devices!=='object')return false;
 const entries=Object.values(devices),roots=entries.filter(d=>d?.type==='disk'&&d.path==='/');
 return roots.length===1&&entries.every(d=>d?.type==='none'||(d?.type==='disk'&&d.path==='/'));
}
function qualifies(instance,name,{uuid,drillId}){
 return instance?.name===name&&name.startsWith('drill-')&&['container','virtual-machine'].includes(instance.type)&&instance.status==='Running'
  &&instance.config?.['volatile.uuid']===uuid&&instance.config?.[DRILL_LABEL]===drillId&&drillIsolated(instance);
}
export function parseInit(raw){const state=String(raw||'').trim().split('\n')[0].trim();return INIT_STATES.has(state)?state:'unsupported';}
export function parseFailedUnits(raw){
 const units=[];for(const line of String(raw||'').split('\n')){const unit=line.trim().split(/\s+/)[0];if(unit&&UNIT.test(unit))units.push(unit);}
 return{failedUnits:units.slice(0,50),failedUnitsTruncated:units.length>50};
}
// /proc/net/tcp{,6}: "sl local_address rem_address st ..." with hex port; st 0A is LISTEN.
export function parseListeningPorts(...tables){
 const ports=new Set();for(const raw of tables)for(const line of String(raw||'').split('\n').slice(1)){
  const cols=line.trim().split(/\s+/);if(cols.length<4||cols[3]!=='0A')continue;
  const port=parseInt(cols[1].split(':').pop(),16);if(Number.isInteger(port)&&port>0&&port<65536)ports.add(port);
 }
 return [...ports].sort((a,b)=>a-b).slice(0,1024);
}
const ok=r=>r?.returnCode===0&&typeof r.stdout==='string'&&r.stdout.length<=262144;

export async function drillChecks(client,name,body={}){
 const {uuid,drillId}=body;
 if(typeof uuid!=='string'||!uuid||uuid.length>128||typeof drillId!=='string'||!DRILL_ID.test(drillId))fail('Supply the drill copy UUID and drill identifier.',400);
 const before=await client.getInstance(name);
 if(!qualifies(before,name,{uuid,drillId}))fail('Drill checks run only on a running, device-isolated restore-drill copy with the expected UUID and drill label.');
 const base={instance:{name,uuid},drillId,checkedAt:new Date().toISOString()};
 const run=async command=>{try{return await client.execNonInteractive(name,command);}catch{return null;}};
 const probe=await run(commands.probe);
 if(!ok(probe)||probe.stdout.trim()!=='Linux')return{...base,agent:'unavailable',init:'unknown',failedUnits:[],failedUnitsTruncated:false,listeningPorts:null,uptimeSeconds:null};
 // is-system-running exits non-zero for degraded and other states; its output still counts.
 const init=await run(commands.init),failed=await run(commands.failed),tcp=await run(commands.tcp),tcp6=await run(commands.tcp6),uptime=await run(commands.uptime);
 const initState=typeof init?.stdout==='string'&&init.stdout.length<=4096?parseInit(init.stdout):'unsupported';
 const units=initState!=='unsupported'&&ok(failed)?parseFailedUnits(failed.stdout):{failedUnits:[],failedUnitsTruncated:false};
 const listeningPorts=ok(tcp)?parseListeningPorts(tcp.stdout,ok(tcp6)?tcp6.stdout:''):null;
 const seconds=ok(uptime)?Number.parseFloat(uptime.stdout.trim().split(/\s+/)[0]):NaN;
 const after=await client.getInstance(name);
 if(!qualifies(after,name,{uuid,drillId}))fail('The drill copy changed identity, power state or isolation during checks; check again.');
 return{...base,agent:'available',init:initState,...units,listeningPorts,uptimeSeconds:Number.isFinite(seconds)&&seconds>=0?Math.round(seconds):null};
}
