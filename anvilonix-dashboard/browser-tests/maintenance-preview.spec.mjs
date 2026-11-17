import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f){await page.goto(f.url+'/workspace/#topology');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await expect(page.locator('.topology-node').first()).toBeVisible();}
async function preview(page,id){await page.locator('[data-topology-picker]').selectOption(id);await page.locator('[data-maintenance-load]').click();await expect(page.locator('.maintenance-preview')).toContainText('Review required');}
for(const width of [1440,390,320])test(`maintenance preview keeps scope, gaps and evidence readable at ${width}px`,async({page})=>{
 const f=await startLogDashboard({topology:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:1000});await enter(page,f);await preview(page,'net:incusbr0');const p=page.locator('.maintenance-preview');await expect(p).toContainText('Workloads in scope (1)');await expect(p).toContainText('web');await expect(p).toContainText('pools: unavailable');await expect(p).toContainText('Recovery readiness is unassessed');await expect(p).toContainText('Frontend');await expect(p).not.toContainText('do-not-copy');await expect(p.locator('[data-maintenance-move]')).toHaveCount(0);await expect(p.locator('[data-maintenance-evacuate]')).toHaveCount(0);
  await p.getByText('Prepare',{exact:true}).click();await expect(p).toContainText('maintenance window');expect(await p.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await preview(page,'pool:default');await expect(p).toContainText('live details unconfirmed');await page.locator('[data-topology-inferred]').check();await expect(p).not.toContainText('Review required');await page.locator('[data-maintenance-load]').click();await expect(p).toContainText('Inferred paths included');await expect(p).toContainText('inferred');
  expect(f.calls.filter(c=>c.method!=='GET')).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
for(const action of ['move','evacuate'])test(`maintenance ${action} handoff opens a fresh review and carries its review identifier`,async({page})=>{
 const f=await startLogDashboard({topology:'cluster'});try{
  await enter(page,f);await preview(page,action==='move'?'net:incusbr0':'host:member-a');await page.locator(action==='move'?'[data-maintenance-move]':'[data-maintenance-evacuate]').click();const dialog=page.locator('#workflow-dialog');await expect(dialog.locator('form')).toBeVisible();expect(f.calls.filter(c=>c.method!=='GET')).toEqual([]);
  await dialog.locator('[name="confirmName"]').fill(action==='move'?'web':'member-a');if(action==='move'){await dialog.locator('[name="expectedUuid"]').fill('synthetic-web');await dialog.locator('[name="mode"]').selectOption('stopped');}
  await dialog.locator('button.primary').click();await expect(dialog).not.toBeVisible();await expect.poll(()=>f.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/'+action)).length).toBe(1);
 }finally{await page.close();await f.close();}
});
test('late maintenance preview cannot replace another target, changed inference, connection or sign-out',async({page})=>{
 const f=await startLogDashboard({topology:'switch'});const releases=[];
 await page.route('**/topology/maintenance-preview?*',async route=>{await new Promise(resolve=>releases.push(resolve));try{await route.fulfill({status:503,json:{error:'late result'}});}catch{}});
 try{await enter(page,f);for(const change of ['target','inference','refresh','connection','signout']){
  await page.locator('[data-topology-picker]').selectOption('inst:web');await page.locator('[data-maintenance-load]').click();await expect.poll(()=>releases.length).toBeGreaterThan(0);
  if(change==='target')await page.locator('[data-topology-picker]').selectOption('net:incusbr0');
  if(change==='inference')await page.locator('[data-topology-inferred]').check();
  if(change==='refresh')await page.locator('[data-topology-refresh]').click();
  if(change==='connection')await page.locator('[data-topology-server]').selectOption('other');
  if(change==='signout'){await page.locator('#header-signout').click();await expect(page.locator('#signin')).toBeVisible();}
  releases.shift()();if(change!=='signout')await expect(page.locator('.topology-workspace')).not.toContainText('Maintenance preview could not be read');
 }
 }finally{releases.forEach(release=>release());await page.close();await f.close();}
});
test('maintenance failure clears its result and refresh offers a safe retry',async({page})=>{const f=await startLogDashboard({topology:true});await page.route('**/topology/maintenance-preview?*',route=>route.fulfill({status:503,json:{error:'unavailable'}}));try{await enter(page,f);await page.locator('[data-topology-picker]').selectOption('inst:web');await page.locator('[data-maintenance-load]').click();await expect(page.locator('.maintenance-preview')).toContainText('could not be read');await page.unroute('**/topology/maintenance-preview?*');await page.locator('[data-maintenance-load]').click();await expect(page.locator('.maintenance-preview')).toContainText('Review required');expect(f.calls.filter(c=>c.method!=='GET')).toEqual([]);}finally{await page.close();await f.close();}});
for(const action of ['evacuate','restore'])test(`existing Resources ${action} opens its form and carries its server-issued review identifier`,async({page})=>{
 const f=await startLogDashboard({topology:'cluster',resources:true});try{await enter(page,f);await page.goto(f.url+'/workspace/#infrastructure');await page.locator('[data-resource-inventory="lab"]').click();const dialog=page.locator('#workflow-dialog');await dialog.locator('[data-resource-group="members"] summary').click();await dialog.locator(`[data-${action}-member][data-member="member-a"]`).click();await expect(dialog.locator('[name="confirmName"]')).toBeVisible();expect(f.calls.filter(c=>c.method!=='GET')).toEqual([]);await dialog.locator('[name="confirmName"]').fill('member-a');await dialog.locator('button.primary').click();await expect(dialog).not.toBeVisible();await expect.poll(()=>f.calls.filter(c=>c.method==='POST'&&c.path.endsWith('/'+action)).length).toBe(1);}finally{await page.close();await f.close();}
});
