import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('API tokens: create one shown once, admin needs confirming, revoke in two steps',async({page})=>{
 const f=await startLogDashboard({live:true,ops:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await enter(page,f,'#administration');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'API tokens'})});
  await expect(panel).toContainText('No tokens yet');
  await panel.locator('[name="role"]').selectOption('admin');
  await expect(panel.locator('.token-admin-confirm')).toBeVisible();
  await panel.locator('[name="role"]').selectOption('operator');
  await expect(panel.locator('.token-admin-confirm')).toBeHidden();
  await expect(panel.locator('.token-role-help')).toContainText('for Deploy');
  await panel.locator('[name="name"]').fill('Deploy');await panel.locator('[name="expires"]').selectOption('90');
  await panel.getByRole('button',{name:'Create token'}).click();
  await expect(panel.locator('.display-link code')).toHaveText(/^anx_0{11}1_k{43}$/);
  await expect(panel.locator('.mini-row').filter({hasText:'Deploy'})).toContainText('operator');
  await expect(panel.locator('.mini-row').filter({hasText:'Deploy'})).toContainText('never used');
  await panel.getByRole('button',{name:'Revoke'}).click();
  await panel.getByRole('button',{name:'Confirm revoke'}).click();
  await expect(panel).toContainText('No tokens yet');
  await expect(panel.locator('.display-link')).toHaveCount(0);
  expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('Maintenance: schedule for an instance, see the banner and instance note, end it early',async({page})=>{
 const f=await startLogDashboard({live:true,ops:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await enter(page,f,'#monitoring');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Maintenance',exact:true})});
  await expect(panel).toContainText('No maintenance scheduled');
  await panel.locator('[name="kind"]').selectOption('instance');
  await expect(panel.locator('[name="instance"]')).toBeVisible();
  await panel.locator('[name="reason"]').fill('Kernel update');
  await panel.getByRole('button',{name:'Schedule maintenance'}).click();
  await expect(page.locator('.maintenance-banner')).toContainText('Instance web on Synthetic lab');
  await expect(page.locator('.maintenance-banner')).toContainText('Kernel update');
  expect(f.opsState.windows[0].scope).toEqual({kind:'instance',serverId:'lab',name:'web'});
  await page.goto(f.url+'/workspace/#infrastructure');
  await page.locator('[data-instance="lab"][data-name="web"]').first().click();
  await expect(page.locator('#instance-body .callout').first()).toContainText('Under maintenance until');
  await page.keyboard.press('Escape');
  await page.goto(f.url+'/workspace/#monitoring');
  await panel.getByRole('button',{name:'End now'}).click();
  await panel.getByRole('button',{name:'Confirm end'}).click();
  await expect(page.locator('.maintenance-banner')).toHaveCount(0);
  await expect(panel.locator('.mini-row').first()).toContainText('Ended');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
