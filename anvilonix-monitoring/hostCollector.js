import https from 'node:https';
const finite=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const percent=v=>finite(v)!==null&&v<=100?v:null;
export function collectorConfig(raw='[]'){
 const list=JSON.parse(raw);if(!Array.isArray(list)||list.length>100)throw Error('Invalid host collector configuration');
 const keys=new Set();
 return list.map(entry=>{
  const url=new URL(entry.url),key=`${entry.sourceId} ${entry.host}`;
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/v1/resources'||!/^[a-f0-9]{64}$/i.test(entry.fingerprint||'')||typeof entry.token!=='string'||entry.token.length<32||typeof entry.sourceId!=='string'||typeof entry.host!=='string'||!entry.host||keys.has(key))throw Error('Invalid host collector configuration');
  keys.add(key);return {...entry,url:url.href};
 });
}
// Authenticate TLS identity before sending the bearer token. No redirects or
// unbounded body reads; this is a metrics-only, explicitly registered endpoint.
export function fetchCollector(config){
 return new Promise((resolve,reject)=>{
  const url=new URL(config.url);let request,done=false;
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);error?reject(Error('Host collector unavailable')):resolve(value);};
  const timer=setTimeout(()=>{finish(true);request?.destroy();},3000);
  request=https.request(url,{method:'GET',rejectUnauthorized:false,agent:false,headers:{Authorization:`Bearer ${config.token}`}},response=>{
   if(response.statusCode!==200){response.destroy();return finish(true);}
   let size=0;const chunks=[];
   response.on('data',chunk=>{size+=chunk.length;if(size>256*1024){response.destroy();finish(true);}else chunks.push(chunk);});
   response.on('error',()=>finish(true));response.on('end',()=>{try{finish(null,JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{finish(true);}});
  });
  request.on('socket',socket=>socket.once('secureConnect',()=>{
   const peer=socket.getPeerCertificate(),now=Date.now(),valid=Date.parse(peer.valid_from)<=now&&Date.parse(peer.valid_to)>=now;
   const actual=String(peer.fingerprint256||'').replace(/:/g,'').toLowerCase();
   if(!valid||actual!==config.fingerprint.toLowerCase()){finish(true);request.destroy();}else request.end();
  }));
  request.on('error',()=>finish(true));
 });
}
export function deriveHostMetrics(before,current){
 const result={cpuPercent:null,ioWaitPercent:null,memoryAvailableBytes:finite(current.memoryAvailableBytes),cpuPressure:percent(current.pressure?.cpu?.some),memoryPressure:percent(current.pressure?.memory?.some),ioPressure:percent(current.pressure?.io?.some),disks:[]};
 const elapsed=(current.uptimeSeconds-before?.uptimeSeconds)*1000;
 const valid=before&&current.bootId===before.bootId&&Number.isFinite(elapsed)&&elapsed>0&&elapsed<=120000;
 if(valid){
  const total=current.cpuTotal-before.cpuTotal,idle=current.cpuIdle-before.cpuIdle,wait=current.cpuIowait-before.cpuIowait;
  if([current.cpuTotal,current.cpuIdle,before.cpuTotal,before.cpuIdle].every(v=>finite(v)!==null)&&total>0&&idle>=0&&idle<=total)result.cpuPercent=(1-idle/total)*100;
  if([current.cpuIowait,before.cpuIowait].every(v=>finite(v)!==null)&&wait>=0&&wait<=total&&total>0)result.ioWaitPercent=wait/total*100;
 }
 result.disks=(Array.isArray(current.disks)?current.disks:[]).slice(0,32).filter(d=>typeof d.name==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(d.name)).map(d=>{
  const old=valid?(before.disks||[]).find(x=>x.name===d.name&&x.deviceId===d.deviceId):null;
  const values=['reads','writes','readMs','writeMs','ioMs'];const reset=!old||values.some(k=>finite(d[k])===null||finite(old[k])===null||d[k]<old[k]);
  const ops=reset?0:d.reads-old.reads+d.writes-old.writes;
  return {name:d.name,awaitMs:!reset&&ops>0?(d.readMs-old.readMs+d.writeMs-old.writeMs)/ops:null,busyPercent:!reset?Math.min(100,(d.ioMs-old.ioMs)/elapsed*100):null,inFlight:finite(d.inFlight)};
 });
 return result;
}
export function createHostCollectors(configs,fetcher=fetchCollector){
 return async ({source,host,before})=>{
  const config=configs.find(c=>c.sourceId===source.id&&c.host===host);if(!config)return {collectorState:'not-configured',before:null};
  try{
   const current=await fetcher(config);
   if(current.schemaVersion!==1||current.hostname!==host||typeof current.bootId!=='string'||!current.bootId||finite(current.uptimeSeconds)===null)throw Error('Invalid identity');
   return {collectorState:'connected',metrics:deriveHostMetrics(before,current),before:current};
  }catch{return {collectorState:'unavailable',before:null};}
 };
}
