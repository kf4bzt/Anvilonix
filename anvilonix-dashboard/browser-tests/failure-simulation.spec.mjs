import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function signIn(page,f,hash){await page.goto(f.url+'/workspace/#'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
async function enter(page,f){await signIn(page,f,'topology');await expect(page.locator('.topology-node').first()).toBeVisible();}
for(const width of [1440,390,320])test(`failure simulation stays readable and read-only at ${width}px`,async({page})=>{
 const f=await startLogDashboard({topology:true,failure:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:1000});await enter(page,f);
  await page.locator('[data-topology-picker]').selectOption('inst:web');await expect(page.locator('[data-failure-load]')).toHaveCount(0);
  await page.locator('[data-topology-picker]').selectOption('host:standalone');
  const p=page.locator('.failure-simulation');await p.locator('[data-failure-reserve]').selectOption('20');await p.locator('[data-failure-load]').click();
  await expect(p).toContainText('Model of an unplanned loss of host-a');await expect(p).toContainText('reserve 20%');await expect(p).toContainText('Needs restore');
  await expect(p).toContainText('Standalone server');await expect(p).toContainText('Frontend');await expect(p).toContainText('Restore success is not verified');await expect(p).toContainText('pools: unavailable');
  await expect(p).not.toContainText('do-not-copy');await expect(page.locator('.maintenance-preview')).toHaveCount(1);
  expect(await p.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  expect(f.calls.find(c=>c.path.includes('failure-simulation')).path).toContain('member=host-a&reservePercent=20');
  expect(f.calls.filter(c=>c.method!=='GET')).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
test('failure simulation errors are explicit and the button stays available to retry',async({page})=>{
 const f=await startLogDashboard({topology:true,failure:'error'});try{
  await enter(page,f);await page.locator('[data-topology-picker]').selectOption('host:standalone');
  const p=page.locator('.failure-simulation');await p.locator('[data-failure-load]').click();await expect(p.getByRole('alert')).toContainText('could not be read');await expect(p.locator('[data-failure-load]')).toBeEnabled();
 }finally{await page.close();await f.close();}
});
test('overview shows N-1 readiness inside infrastructure confidence',async({page})=>{
 const f=await startLogDashboard({insights:true,failure:true});try{
  await page.setViewportSize({width:390,height:844});await signIn(page,f,'overview');
  const card=page.locator('[data-insights-panel] [data-readiness]');await expect(card).toContainText('N-1 readiness');await expect(card).toContainText('Standalone server');await expect(card).toContainText('1 of 1 dependent service(s) down');
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 }finally{await page.close();await f.close();}
});
