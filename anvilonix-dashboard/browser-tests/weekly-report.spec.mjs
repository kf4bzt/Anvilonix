import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('Weekly report: needs the token, previews, sends, and is scheduled',async({page})=>{
 const f=await startLogDashboard({live:true,ops:true,history:true,hosts:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#administration');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Weekly report'})});
  await expect(panel.locator('[data-report-need-token]')).toContainText('Create one under Administration → API tokens');
  await expect(panel.locator('[data-report-need-token] a[href="#hosts"]')).toHaveText('Host access → Scheduled updates');
  await expect(panel.getByRole('button',{name:'Preview'})).toBeDisabled();
  // The token is the one scheduled updates use.
  await page.goto(f.url+'/workspace/#hosts');
  const sched=page.locator('[data-update-schedules]');
  await sched.locator('[name="token"]').fill(`anx_${'a'.repeat(12)}_${'b'.repeat(43)}`);await sched.getByRole('button',{name:'Save token'}).click();
  await expect(sched).toContainText('Token saved');
  await page.goto(f.url+'/workspace/#administration');
  await panel.getByRole('button',{name:'Preview'}).click();
  const pre=panel.locator('.report-preview pre');
  await expect(pre).toContainText('Uptime (7 days): Gitea 99.6%');
  await expect(pre).toContainText('Capacity: pool default full in ~7 days');
  await expect(pre).toContainText('Right-sizing: 1 suggestion (web memory 8GiB→1536MiB)');
  await expect(panel.locator('.report-preview .pill')).toHaveText('warning');
  await panel.getByRole('button',{name:'Send now'}).click();
  await expect(page.locator('#notice')).toContainText('Weekly report sent');
  expect(f.opsState.notes.at(-1).title).toBe('Weekly lab report');
  await expect(panel).toContainText('Last sent');
  // A delivery Control fails is said in the panel, with the reason, and stays there.
  const push=f.opsState.notes.push;f.opsState.notes.push=()=>{throw Object.assign(new Error('Delivery failed: the destination did not accept the message'),{status:502});};
  await panel.getByRole('button',{name:'Send now'}).click();
  await expect(page.locator('#notice')).toContainText('Report not delivered: Incus Control');
  await expect(panel.locator('[data-report-failed]')).toContainText('was not delivered: Incus Control');
  f.opsState.notes.push=push;
  await panel.locator('[name="enabled"]').check();await panel.locator('[name="day"]').selectOption('1');await panel.locator('[name="time"]').fill('08:15');
  await panel.getByRole('button',{name:'Save'}).click();
  await expect(page.locator('#notice')).toContainText('Weekly report on: next Mon');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
