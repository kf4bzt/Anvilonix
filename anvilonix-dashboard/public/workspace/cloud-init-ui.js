import {cloudInitPreset} from './cloudInitPresets.js';
const snippets={
  'ssh-key': ['ssh_authorized_keys','ssh_authorized_keys:\n  - ssh-ed25519 AAAA... replace-with-your-public-key'],
  packages: ['packages','packages:\n  - htop'],
  user: ['users',"users:\n  - default\n  - name: deploy\n    groups: [sudo]\n    shell: /bin/bash\n    sudo: ['ALL=(ALL) NOPASSWD:ALL']\n    lock_passwd: true\n    ssh_authorized_keys:\n      - ssh-ed25519 AAAA... replace-with-your-public-key"],
  runcmd: ['runcmd','runcmd:\n  - echo "hello from cloud-init"'],
  hostname: ['hostname','hostname: my-host'],
};
export function appendCloudSnippet(current,kind){
  const snippet=snippets[kind];if(!snippet)throw Error('Unknown cloud-init helper.');
  if(current.trim()&&!current.startsWith('#cloud-config'))throw Error('User-data must begin with #cloud-config before adding a snippet.');
  const key=snippet[0];if(new RegExp(`^(?:${key}|"${key}"|'${key}')\\s*:`, 'm').test(current))throw Error(`${key} already exists. Edit that section rather than adding a duplicate YAML key.`);
  const next=current.trim()?`${current.replace(/\n*$/,'')}\n\n${snippet[1]}\n`:`#cloud-config\n${snippet[1]}\n`;
  if(next.length>8192)throw Error('Cloud-init exceeds the 8192-character editor limit.');return next;
}
export function accountCloudInit(values,{imageSource,image,current}){
  if(imageSource!=='remote'||!image.split('/').includes('cloud'))throw Error('Choose a Linux Containers catalog /cloud image before generating an account template.');
  if(current.trim())throw Error('User-data already contains YAML. Clear it explicitly before generating an account template.');
  const result=cloudInitPreset(values);if(result.length>8192)throw Error('Generated cloud-init is too large.');return result;
}
export function cloudInitEditor(){return `<details data-cloud-init><summary>Cloud-init (optional)</summary>
  <p class="muted">For containers and VMs on first boot. Choose a /cloud image with cloud-init installed; these helpers do not install it in a default image.</p>
  <div class="cloud-init-helpers">${[['ssh-key','SSH key'],['packages','Install packages'],['user','Create a user'],['runcmd','Run a command'],['hostname','Set hostname']].map(([key,label])=>`<button type="button" class="secondary" data-cloud-snippet="${key}">＋ ${label}</button>`).join('')}</div>
  <label>Account template<select data-cloud-family><option value="">Choose a template</option><option value="debian">Ubuntu / Debian — user account</option><option value="rhel">Rocky / AlmaLinux / Fedora — user account</option></select></label>
  <label>Guest username<input data-cloud-username autocomplete="off" maxlength="32"></label>
  <label>Console password<input data-cloud-password type="password" autocomplete="new-password" maxlength="1024"></label>
  <label>SSH public key (optional)<textarea data-cloud-key rows="3" maxlength="4096" spellcheck="false"></textarea></label>
  <p class="muted">A password enables console login and sudo with that password; SSH password login stays disabled. Generated YAML contains the password. Key-only accounts lock password login and use passwordless sudo. Do not share this YAML or save it in a reusable template.</p>
  <button type="button" class="secondary" data-cloud-generate>Generate cloud-init</button><p class="muted" data-cloud-status role="status" aria-live="polite"></p>
  <label>User-data (cloud-config YAML)<textarea name="cloudInitUserData" rows="8" maxlength="8192" spellcheck="false" placeholder="#cloud-config"></textarea></label>
  <details><summary>Advanced cloud-init</summary><label>Vendor-data (cloud-config YAML)<textarea name="cloudInitVendorData" rows="5" maxlength="8192" spellcheck="false" placeholder="#cloud-config"></textarea></label><label>Network-config (DHCP is the default)<textarea name="cloudInitNetworkConfig" rows="5" maxlength="8192" spellcheck="false" placeholder="version: 2"></textarea></label></details>
  <p class="muted">Review generated snippets and replace placeholder keys/names. The create-user snippet uses the sudo group; use the matching account template for other distributions. Combined cloud-init is limited to 8 KiB and excluded from operation history. Configuration remains on the Incus instance.</p></details>`;}
export function bindCloudInitEditor(form){
  const get=s=>form.querySelector(s),data=form.elements.cloudInitUserData,status=get('[data-cloud-status]');
  function run(fn){try{fn();status.textContent='Cloud-init updated below. Review the YAML before creating the instance.';}catch(e){status.textContent=e.message;}}
  form.querySelectorAll('[data-cloud-snippet]').forEach(b=>b.onclick=()=>run(()=>{data.value=appendCloudSnippet(data.value,b.dataset.cloudSnippet);}));
  get('[data-cloud-generate]').onclick=()=>run(()=>{
    data.value=accountCloudInit({family:get('[data-cloud-family]').value,username:get('[data-cloud-username]').value.trim(),password:get('[data-cloud-password]').value,sshKey:get('[data-cloud-key]').value.trim()},{imageSource:form.elements.imageSource.value,image:form.elements.image.value,current:data.value});
    get('[data-cloud-password]').value='';
  });
}
