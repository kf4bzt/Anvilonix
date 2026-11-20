// Maintenance windows, held by Incus Control: validation of what the Dashboard sends, and
// the view it shows. Control enforces the same rules; this gives clear messages first.
const bad=message=>Object.assign(new Error(message),{statusCode:400,expose:true});
const text=(v,max)=>typeof v==='string'?v.slice(0,max):null;
const when=v=>typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v))?v:null;
const KINDS=['all','server','instance','service'];

export function maintenanceRequest(body){
  const kind=body?.scope?.kind;
  if(!KINDS.includes(kind))throw bad('Choose what the maintenance covers');
  const scope={kind};
  const id=v=>typeof v==='string'&&v&&v.length<=200&&![...v].some(c=>c.charCodeAt(0)<32)?v:null;
  if(kind==='server'||kind==='instance'){scope.serverId=id(body.scope.serverId);if(!scope.serverId)throw bad('Choose a server');}
  if(kind==='instance'||kind==='service'){scope.name=id(body.scope.name);if(!scope.name)throw bad(kind==='instance'?'Choose an instance':'Choose a service');}
  const reason=typeof body?.reason==='string'?body.reason.trim():'';
  if(reason.length>200||/[\x00-\x1f]/.test(reason))throw bad('Reason: up to 200 characters on one line');
  const minutes=Number(body?.durationMinutes);
  if(!Number.isInteger(minutes)||minutes<1||minutes>7*24*60)throw bad('Duration: 1 minute to 7 days');
  const out={scope,reason,durationMinutes:minutes};
  if(body?.startsAt){const t=Date.parse(body.startsAt);if(!Number.isFinite(t))throw bad('Invalid start time');out.startsAt=new Date(t).toISOString();out.endsAt=new Date(t+minutes*60000).toISOString();delete out.durationMinutes;}
  return out;
}

export function windowView(w){
  const s=w?.scope||{};
  return {id:text(w?.id,64),scope:{kind:KINDS.includes(s.kind)?s.kind:'all',...(s.serverId?{serverId:text(s.serverId,200)}:{}),...(s.name?{name:text(s.name,200)}:{})},
    reason:text(w?.reason,200)||'',startsAt:when(w?.startsAt),endsAt:when(w?.endedAt||w?.endsAt),plannedEnd:when(w?.endsAt),state:['active','upcoming','ended'].includes(w?.state)?w.state:'ended',createdBy:text(w?.createdBy,100),endedBy:text(w?.endedBy,100)};
}
