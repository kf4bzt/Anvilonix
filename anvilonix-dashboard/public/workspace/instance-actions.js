const esc=v=>String(v??'Unknown').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const button=(label,attribute,primary=false)=>`<button class="${primary?'primary':'secondary'}" ${attribute}>${label}</button>`;
export function renderInstanceActions(instance,{native=false,launch='',advanced='',expanded=[],canMove=false,canManagePorts=false}={}){
 const open=new Set(expanded),running=instance.status==='Running',stopped=instance.status==='Stopped',vm=['virtual-machine','vm'].includes(instance.type);
 const group=(key,title,description,body)=>`<details class="instance-action-group" data-action-group="${key}" ${open.has(key)?'open':''}><summary><span class="action-group-copy"><strong>${title}</strong><small>${description}</small></span></summary><div class="action-group-content">${body}</div></details>`;
 const buttons=items=>`<div class="action-group-buttons">${items.join('')}</div>`;
 let html='';
 if(native){
  const power=running?[button('Stop','data-power="stop"'),button('Restart','data-power="restart"'),button('Terminal','data-native-terminal'),...(vm?[button('Graphical console','data-native-graphical'),button('Guest shutdown','data-native-guest-shutdown')]:[])]:stopped?[button('Start','data-power="start"',true)]:[];
  html+=`<section class="instance-actions-operate" aria-label="Power and console"><h3>Power and console</h3>${power.length?buttons(power):`<p class="muted">Current state: ${esc(instance.status)}. Inspect live details and boot output before choosing a power action in advanced tools.</p>`}${launch?`<div class="instance-app-launch">${launch}</div>`:''}</section>`;
  html+=group('settings','Settings','Resources, disks, interfaces and startup',buttons([button('Edit resources','data-native-resources'),button('Startup settings','data-native-startup'),button('Expand root disk','data-native-root-disk'),button('Resource profiles','data-native-resource-profiles'),button('Network interfaces','data-native-network-interfaces'),...(canManagePorts?[button('Proxy ports…','data-native-ports')]:[])]));
  html+=group('diagnostics','Diagnostics','Live details, boot logs and guest inspection',buttons([button('Live details','data-native-details'),button('Boot output / live logs','data-native-boot'),...(running?[button('Guest network','data-native-guest-network')]:[]),...(running&&vm?[button('Guest storage','data-native-guest-storage')]:[])]));
  html+=group('recovery','Recovery','Snapshots and backups',buttons([button('Snapshots','data-native-snapshots'),button('Create backup','data-native-backup')]));
  html+=group('image','Reuse this system','Build more instances that start like this one',`<p class="muted">Saves this instance's packages, files and settings as an image. The instance keeps running.</p>${button('Create image…','data-native-publish')}`);
  if(canMove){
    html+=group('maintenance','Maintenance','Instance mobility and cluster operations',buttons([button('Move to another member…','data-native-move')]));
  }
  html+=group('delete','Delete instance','Permanent removal requires confirmation',`<p class="muted">Review the instance identity and backup before permanently deleting its local data.</p>${button('Delete instance…','data-native-delete')}`);
 }else if(launch)html+=`<div class="instance-app-launch">${launch}</div>`;
 if(advanced)html+=group('advanced','Advanced apps','Open the Backups app',`<div class="action-group-buttons">${advanced}</div>`);
 return html;
}
