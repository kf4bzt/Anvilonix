import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

async function enter(page,f){await page.goto(f.url+'/workspace/#activity');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

for(const width of [1440,390])test(`Activity: changes, alerts and Backups in one timeline, with filters, at ${width}px`,async({page})=>{
 const f=await startLogDashboard({activity:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:1000});await enter(page,f);
  await expect(page.locator('nav a[data-page="activity"]')).toHaveAttribute('aria-current','page');
  const rows=page.locator('[data-activity-event]');
  await expect(rows).toHaveCount(6);
  await expect(rows.nth(0)).toContainText('Changed alert rules or notifications');await expect(rows.nth(0)).toContainText('alice');
  await expect(rows.nth(1)).toContainText('Backup run cancelled');await expect(rows.nth(1)).toContainText('Incus restarted on lab04');
  await expect(rows.nth(2)).toContainText('API token Weekly report');
  await expect(page.locator('tr.activity-day')).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  const filters=page.locator('[data-activity-filters]');
  await filters.locator('[name="problems"]').selectOption('problems');
  await expect(rows).toHaveCount(3);
  await filters.locator('[name="source"]').selectOption('backups');
  await expect(rows).toHaveCount(1);await expect(rows.first()).toContainText('exceeds its reviewed bound');
  await filters.locator('[name="source"]').selectOption('all');await filters.locator('[name="problems"]').selectOption('all');
  await filters.locator('[name="query"]').fill('mallory');
  await expect(rows).toHaveCount(1);await expect(rows.first()).toContainText('Refused (HTTP 401)');
  await expect(filters.locator('[name="query"]')).toBeFocused();
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('Activity: a source that does not answer is said, not hidden',async({page})=>{
 const f=await startLogDashboard({live:true});
 try{await enter(page,f);await expect(page.locator('[data-activity-gap="backups"]')).toContainText('not connected');}
 finally{await page.close();await f.close();}
});
