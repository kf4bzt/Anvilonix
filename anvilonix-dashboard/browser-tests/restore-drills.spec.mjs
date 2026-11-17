import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f){await page.goto(f.url+'/workspace/#protection');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
for(const width of [1440,390,320])test(`restore drill history and leftovers stay readable at ${width}px`,async({page})=>{
 const f=await startLogDashboard({drills:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:1000});await enter(page,f);
  const panel=page.locator('[data-drills-panel]');
  await expect(panel).toContainText('Passed');await expect(panel).toContainText('4m12s');await expect(panel).toContainText('Degraded');
  await expect(panel).toContainText('missing 80');await expect(panel).toContainText('Copy not deleted');
  await expect(panel.locator('[data-drill-leftover]')).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
test('a leftover drill copy is deleted only after typing its exact name',async({page})=>{
 const f=await startLogDashboard({drills:true});try{
  await enter(page,f);const form=page.locator('[data-drill-leftover="drill-web-abcdef"]');
  await form.locator('[name="confirmName"]').fill('drill-web');await form.getByRole('button',{name:'Delete drill copy'}).click();
  await expect(page.locator('[data-drills-panel] .callout')).toContainText('Confirm the exact drill copy name');
  expect(f.calls.some(c=>c.method==='DELETE')).toBe(false);
  await form.locator('[name="confirmName"]').fill('drill-web-abcdef');await form.getByRole('button',{name:'Delete drill copy'}).click();
  await expect(page.locator('[data-drill-leftover]')).toHaveCount(0);
  expect(f.calls.filter(c=>c.method==='DELETE').map(c=>c.path)).toEqual(['/api/servers/lab/instances/drill-web-abcdef']);
 }finally{await page.close();await f.close();}
});
test('the drills panel summarises the last 30 days',async({page})=>{
 const f=await startLogDashboard({drills:true});try{
  await enter(page,f);await expect(page.locator('[data-drills-panel]')).toContainText(/Last 30 days: \d+ drill\(s\) across \d+ instance\(s\)/);
 }finally{await page.close();await f.close();}
});
test('maintenance preview shows the latest drill for each workload',async({page})=>{
 const f=await startLogDashboard({topology:true,drills:true});try{
  await page.goto(f.url+'/workspace/#topology');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  await page.locator('[data-topology-picker]').selectOption('inst:web');await page.locator('[data-maintenance-load]').click();
  await expect(page.locator('.maintenance-preview')).toContainText('Drill degraded');
 }finally{await page.close();await f.close();}
});
