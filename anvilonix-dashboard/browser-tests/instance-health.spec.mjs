import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

for(const width of [1440,390])test(`Instance table shows health, address and usage, and the panel summarises them at ${width}px`,async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#infrastructure');
  const row=page.locator('tbody tr').filter({hasText:'web'});
  await expect(row.locator('.health')).toHaveText('Needs attention');
  await expect(row).toContainText('Memory above 85%');
  await expect(row.locator('.health')).toHaveAttribute('title',/Memory above 85%.*Running/);
  await expect(row).toContainText('10.0.234.73');await expect(row).toContainText('up 5h');
  await expect(row).toContainText('700 MiB');await expect(row).toContainText('3.0 GiB');await expect(row).toContainText('of 10.0 GiB');
  await expect(row.locator('td.usage').first()).toHaveText('—','CPU needs Monitoring');
  await expect(row.locator('progress')).toHaveCount(1,'only disk has a known limit here');
  await row.locator('[data-instance="lab"][data-name="web"]').first().click();
  const s=page.locator('#instance-body .instance-summary');
  await expect(s.locator('.health')).toHaveText('Needs attention');
  await expect(s.locator('li.reason-warn')).toHaveText('Memory above 85%');
  await expect(s.locator('.summary-tile').filter({hasText:'Address'})).toContainText('10.0.234.73');
  await expect(s.locator('.summary-tile').filter({hasText:'CPU'})).toContainText('Add Monitoring to measure');
  await expect(s.locator('.summary-tile').filter({hasText:'Last backup'})).toContainText('Backups not added');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
