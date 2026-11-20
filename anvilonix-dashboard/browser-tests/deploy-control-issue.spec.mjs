import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('When Deploy cannot sign in to Control, its deployments still show with a clear reason',async({page})=>{
 const f=await startLogDashboard({live:true,deployIssue:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#deploy');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  await expect(page.locator('#content .callout').first()).toContainText('two-factor sign-in turned on');
  const progress=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Deployment progress'})});
  await expect(progress).toContainText('web');
  await expect(progress.locator('.pill').first()).toHaveText('Needs attention');
  await expect(page.locator('#content')).not.toContainText('Partial data');
  await page.goto(f.url+'/workspace/#administration');
  await expect(page.locator('#content')).toContainText('DEPLOY_CONTROL_USERNAME');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
