import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
// Same path as the 30-second timer: a refresh that does not move focus.
const backgroundRefresh=page=>page.evaluate(()=>document.getElementById('refresh').click());
const row=(h,name)=>h.locator('tr').filter({has:page=>page,hasText:name});

for(const width of [1440,390])test(`Host access: pin host keys, scan, see host updates and remove at ${width}px`,async({page})=>{
 const f=await startLogDashboard({hosts:true}),dialogs=[],errors=[];page.on('dialog',d=>{dialogs.push(d.message());d.dismiss();});page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#hosts');
  const h=page.locator('[data-hosts]');
  await expect(h).toContainText('Runner key');await expect(h).toContainText('SHA256:runner-key');
  await expect(h.locator('.hosts-script')).toContainText('useradd --system anvilonix-hosts');
  await expect(h).toContainText('Set HOSTS_SOURCE_ADDRESS');
  await expect(h).toContainText('Cluster with 2 members. 0 set up.');
  const a=h.locator('tr').filter({hasText:'member-a'}),b=h.locator('tr').filter({hasText:'member-b'});
  // An address is required; a typed one survives a background refresh.
  await a.getByRole('button',{name:'Fetch host key'}).click();await expect(h.locator('[role="alert"]')).toContainText('Enter the SSH address for member-a.');
  await a.locator('input[name^="addr:"]').fill('10.0.0.1');
  await backgroundRefresh(page);await expect(a.locator('input[name^="addr:"]')).toHaveValue('10.0.0.1');
  await a.getByRole('button',{name:'Fetch host key'}).click();
  await expect(a).toContainText('Compare with the host');await expect(a.locator('input[value="SHA256:member-a-ed25519"]')).toBeChecked();
  await a.getByRole('button',{name:'Trust this key'}).click();
  await expect(h).toContainText('member-a is set up. Scan it to check access.');
  await expect(a).toContainText('10.0.0.1');await expect(a).toContainText('SHA256:member-a-ed25519');await expect(a).toContainText('Not scanned yet');
  expect(f.hostsCalls.find(c=>c.method==='PUT').body).toEqual({reviewId:'review-10.0.0.1',fingerprint:'SHA256:member-a-ed25519',user:'alice'});
  // The runner's reason is shown when no key comes back; a non-default key can be chosen.
  await b.locator('input[name^="addr:"]').fill('10.0.0.9');await b.getByRole('button',{name:'Fetch host key'}).click();
  await expect(h.locator('[role="alert"]')).toContainText('no SSH host key received from 10.0.0.9:22');
  await b.locator('input[name^="addr:"]').fill('10.0.0.2');await b.getByRole('button',{name:'Fetch host key'}).click();
  await b.locator('input[value="SHA256:rsa-10.0.0.2"]').check();await b.getByRole('button',{name:'Trust this key'}).click();
  await expect(b).toContainText('ssh-rsa SHA256:rsa-10.0.0.2');
  await expect(h).toContainText('2 set up.');
  // Scan: one host reports updates, the other cannot be reached.
  await h.getByRole('button',{name:'Scan all'}).click();
  await expect(h.locator('[role="alert"]')).toContainText('1 host could not be scanned');
  await expect(a).toContainText('12 packages (3 security)');await expect(a).toContainText('Reboot required');await expect(a).toContainText('Incus 6.19 available');
  await expect(b).toContainText('SSH refused the runner key. Run the setup script on this host.');
  // The Updates panel sums the hosts.
  await page.goto(f.url+'/workspace/#infrastructure');
  const cell=page.locator('.updates-hosts').first();
  await expect(cell).toContainText('12 packages (3 security) · 1 needs reboot · Incus 6.19 available');await expect(cell).toContainText('1 failed');await expect(cell).toContainText('1 of 2 hosts checked');
  await page.getByRole('button',{name:'Scan hosts'}).click();await expect(page.locator('#notice')).toContainText('1 host could not be scanned');
  expect(f.hostsCalls.filter(c=>c.path==='/api/scan').at(-1).body).toEqual({user:'alice'});
  // Removing access asks first.
  await page.goto(f.url+'/workspace/#hosts');
  await b.getByRole('button',{name:'Remove'}).click();await expect(b).toContainText('Remove access?');
  await b.getByRole('button',{name:'Remove'}).click();
  await expect(h).toContainText('Removed member-b. Its authorized key stays on the host until you delete it there.');
  await expect(b.getByRole('button',{name:'Fetch host key'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(dialogs).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('Host access explains a Dashboard without Anvilonix Hosts',async({page})=>{
 const f=await startLogDashboard();try{
  await enter(page,f,'#hosts');
  await expect(page.locator('[data-hosts]')).toContainText('Anvilonix Hosts is not configured');
  await page.goto(f.url+'/workspace/#infrastructure');
  await expect(page.locator('.updates-hosts').first()).toContainText('Not set up');
 }finally{await page.close();await f.close();}
});
