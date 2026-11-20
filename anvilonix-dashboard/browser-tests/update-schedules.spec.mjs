import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('Scheduled updates: save a token, add a schedule, pause it and delete it',async({page})=>{
 const f=await startLogDashboard({live:true,hosts:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#hosts');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  const panel=page.locator('[data-update-schedules]');
  await expect(panel).toContainText('Scheduled updates');
  await panel.locator('[name="token"]').fill('not-a-token');await panel.getByRole('button',{name:'Save token'}).click();
  await expect(page.locator('#notice')).toContainText('Paste an Incus Control API token');
  await panel.locator('[name="token"]').fill(`anx_${'a'.repeat(12)}_${'b'.repeat(43)}`);await panel.getByRole('button',{name:'Save token'}).click();
  await expect(panel).toContainText('Token saved');
  await panel.locator('[name="name"]').fill('Sunday patching');
  await panel.locator('[name="day"][value="6"]').check();
  await panel.locator('[name="time"]').fill('03:30');
  await panel.getByRole('button',{name:'Add schedule'}).click();
  const row=panel.locator('.mini-row').filter({hasText:'Sunday patching'});
  await expect(row).toContainText('Sun, Sat at 03:30');
  await expect(row).toContainText('next ');
  await expect(row.getByRole('button',{name:'Run now'})).toBeEnabled();
  // Run now: scans, reviews, and here the review refuses (hosts not set up), so nothing runs.
  await row.getByRole('button',{name:'Run now'}).click();
  await expect(row).toContainText('Skipped',{timeout:45000});
  await expect(row.getByRole('button',{name:'Run now'})).toBeEnabled({timeout:15000});
  await expect(row).toContainText('is not set up in Host access');
  await row.locator('[data-schedule-enable]').uncheck();
  await expect(row).toContainText('paused');
  await row.getByRole('button',{name:'Delete'}).click();
  await panel.locator('.mini-row').filter({hasText:'Sunday patching'}).getByRole('button',{name:'Confirm delete'}).click();
  await expect(panel).toContainText('No schedules yet');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
