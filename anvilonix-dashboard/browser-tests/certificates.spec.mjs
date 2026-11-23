import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('Certificates: shown on the Monitoring page, with an alert rule for the warning days',async({page})=>{
 const f=await startLogDashboard({live:true,history:true,alerts:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#monitoring');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Certificates'})});
  const gitea=panel.locator('tr').filter({hasText:'git.lab.invalid'});
  await expect(gitea).toContainText('Expiring soon');
  await expect(gitea).toContainText('in 9 days');
  await expect(gitea).toContainText('alert sent');
  await expect(gitea).toContainText("Let's Encrypt");
  const nas=panel.locator('tr').filter({hasText:'nas.lab.invalid:8443'});
  await expect(nas).toContainText('Valid');
  await expect(nas).toContainText('Not trusted');
  // The rule sits with the other Monitoring rules on the same page.
  const rules=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Active rules'})});
  await expect(rules.locator('tr').filter({hasText:'Certificate expiring (Monitoring)'})).toContainText('14 days');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
