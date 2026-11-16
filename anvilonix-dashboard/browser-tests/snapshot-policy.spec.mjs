import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
test('snapshot policy opens from recovery, reviews values, and saves once after exact confirmation',async({page})=>{
  const fixture=await startLogDashboard({snapshotPolicy:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(fixture.url+'/workspace/#infrastructure');
    await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
    await page.locator('[data-instance="lab"][data-name="web"]').first().click();
    await page.locator('[data-action-group="recovery"] summary').click();await page.locator('[data-native-snapshots]').click();await page.locator('[data-snapshot-policy]').click();
    await expect(page.getByText('@weekly / 4w')).toBeVisible();
    await page.locator('[name="schedule"]').selectOption('@daily');await page.locator('[name="expiry"]').fill('7d');await page.getByRole('button',{name:'Review snapshot policy →'}).click();
    await expect(page.getByRole('cell',{name:'@daily',exact:true})).toBeVisible();await expect(page.getByText('Retained snapshot expiry dates are unchanged.')).toBeVisible();
    await page.locator('[name="confirmName"]').fill('wrong');await page.getByRole('button',{name:'Save snapshot policy'}).click();await expect(page.getByText('Confirm the exact instance name')).toBeVisible();
    expect(fixture.calls.filter(c=>c.path.endsWith('/snapshot-policy')&&c.method==='POST')).toHaveLength(0);
    await page.locator('[name="confirmName"]').fill('web');await page.getByRole('button',{name:'Save snapshot policy'}).click();
    await expect.poll(()=>fixture.calls.filter(c=>c.path.endsWith('/snapshot-policy')&&c.method==='POST').length).toBe(1);expect(errors).toEqual([]);
  }finally{await page.close();await fixture.close();}
});
