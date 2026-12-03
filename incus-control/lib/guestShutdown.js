const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const probe=['sh','-c','test -d /run/systemd/system && command -v systemctl >/dev/null && printf anvilonix-systemd-ready'];
const identity=(i,name,uuid)=>i?.name===name&&i.type==='virtual-machine'&&typeof i.config?.['volatile.uuid']==='string'&&i.config['volatile.uuid']&&(uuid===undefined||i.config['volatile.uuid']===uuid);
export async function guestShutdownOptions(client,name){
  const i=await client.getInstance(name);if(!identity(i,name)||i.status!=='Running')fail('Guest shutdown requires a running VM with a stable identity.');
  let result;try{result=await client.execNonInteractive(name,probe);}catch{fail('The VM guest agent is unavailable. Use normal Stop or inspect the guest.');}
  if(result.returnCode!==0||result.stdout!=='anvilonix-systemd-ready')fail('Guest shutdown requires a responding Linux guest agent and systemd.');
  const after=await client.getInstance(name);if(!identity(after,name,i.config['volatile.uuid'])||after.status!=='Running')fail('VM identity or state changed; review again.');
  return {name,uuid:i.config['volatile.uuid'],status:'Running',method:'systemd-guest-agent'};
}
export async function guestShutdown(client,name,body,{sleep=ms=>new Promise(r=>setTimeout(r,ms)),attempts=30}={}){
  if(body.confirmName!==name||typeof body.expectedUuid!=='string'||!body.expectedUuid)fail('Confirm the exact VM name and reviewed identity.',400);
  const before=await client.getInstance(name);if(!identity(before,name,body.expectedUuid)||before.status!=='Running')fail('VM identity or state changed; review again.');
  const options=await guestShutdownOptions(client,name);if(options.uuid!==body.expectedUuid)fail('VM identity changed; review again.');
  // Probe only before dispatch; a disconnected agent can mean shutdown started.
  // Never resubmit poweroff or fall back to ACPI/force after ambiguous dispatch.
  try{await client.execNonInteractive(name,['systemctl','poweroff','--no-block']);}catch{/* a dropped connection can mean the shutdown already started; the poll below decides */}
  for(let n=0;n<attempts;n++){
    let i;try{i=await client.getInstance(name);}catch{fail('Guest shutdown was submitted; final VM state is unavailable. Inspect before retrying.');}
    if(!identity(i,name,body.expectedUuid))fail('VM identity changed after shutdown submission. Inspect the target.');
    if(i.status==='Stopped')return {ok:true,status:'Stopped',method:options.method};
    await sleep(1000);
  }
  fail('Guest shutdown was submitted, but Stopped state was not confirmed. Inspect the VM before retrying. No force-stop was used.');
}
