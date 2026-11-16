import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
test.use({timezoneId:'America/Chicago'});
for(const mode of ['date','forever','shorten'])test(`snapshot expiry ${mode} reviews the exact value and requires both names`,async({page})=>{
  const fixture=await startLogDashboard({snapshotExpiry:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(fixture.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
    await page.locator('[data-instance="lab"][data-name="web"]').first().click();await page.locator('[data-action-group="recovery"] summary').click();await page.locator('[data-native-snapshots]').click();await page.locator('[data-snapshot-expiry="snap0"]').click();
    const expiresAt=mode==='forever'?null:mode==='shorten'?'2030-01-15T18:30:00.000Z':'2030-03-01T18:30:00.000Z';
    if(mode==='forever'){await page.locator('[name="retention"]').selectOption('forever');await expect(page.locator('[name="expiryDate"]')).toBeDisabled();}
    else await page.locator('[name="expiryDate"]').fill(mode==='shorten'?'2030-01-15T12:30':'2030-03-01T12:30');
    await page.getByRole('button',{name:'Review expiry →'}).click();
    if(expiresAt)await expect(page.getByText(expiresAt,{exact:false})).toBeVisible();else await expect(page.getByText('Keep indefinitely',{exact:true})).toBeVisible();
    if(mode==='shorten')await expect(page.getByText('This shortens retention.',{exact:false})).toBeVisible();
    await page.locator('[name="confirmName"]').fill('web');await page.locator('[name="confirmSnapshot"]').fill('wrong');await page.getByRole('button',{name:'Save snapshot expiry'}).click();await expect(page.getByText('Confirm the exact instance and snapshot names')).toBeVisible();expect(fixture.expiryWrites).toHaveLength(0);
    await page.locator('[name="confirmSnapshot"]').fill('snap0');await page.getByRole('button',{name:'Save snapshot expiry'}).click();await expect.poll(()=>fixture.expiryWrites.length).toBe(1);expect(fixture.expiryWrites[0].expiresAt).toBe(expiresAt);expect(fixture.expiryWrites[0].snapshotName).toBe('snap0');expect(errors).toEqual([]);
  }finally{await page.close();await fixture.close();}
});
