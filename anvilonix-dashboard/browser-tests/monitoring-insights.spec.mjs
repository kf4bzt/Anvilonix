import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('Insights: forecasts, sustained usage and a right-sizing suggestion that opens the resources form pre-filled',async({page})=>{
 const f=await startLogDashboard({live:true,history:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await enter(page,f,'#monitoring');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Insights',exact:true})});
  await expect(panel.locator('.insight-warning')).toContainText('web: CPU above 90% of its limit for 15 minutes');
  const row=panel.locator('tr').filter({hasText:'Pool default'});
  await expect(row).toContainText('80%');await expect(row).toContainText('+3 pts');await expect(row).toContainText('About 7 days');
  await expect(row).toHaveClass(/insight-soon/);
  await expect(panel.locator('tr').filter({hasText:'web root disk'})).toContainText('Not growing');
  await expect(panel).toContainText('Memory 8GiB → 1536MiB');
  await panel.getByRole('button',{name:'Review change'}).click();
  const dialog=page.locator('#workflow-dialog');
  await expect(dialog).toContainText('Suggested from Monitoring');
  await expect(dialog.locator('[name="memory"]')).toHaveValue('1536MiB');
  await page.keyboard.press('Escape');
  // The instance overview shows what applies to it.
  await page.goto(f.url+'/workspace/#infrastructure');
  await page.locator('[data-instance="lab"][data-name="web"]').first().click();
  const mine=page.locator('#instance-body .instance-insights');
  await expect(mine).toContainText('web: CPU above 90%');
  await expect(mine).toContainText('Suggested: Memory 8GiB → 1536MiB');
  await expect(mine.getByRole('button',{name:'Review change'})).toBeVisible();
  expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('Alert rules: the Monitoring rules edit their percent, minutes and days',async({page})=>{
 const f=await startLogDashboard({live:true,alerts:true});
 try{
  await enter(page,f,'#monitoring');
  const rules=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Active rules'})});
  await expect(rules.locator('tr').filter({hasText:'Disk or pool forecast to fill'})).toContainText('14 days');
  await page.getByRole('button',{name:'Edit rules'}).click();
  await rules.locator('[data-alert-time="capacityForecast"]').fill('21');
  await rules.locator('[data-alert-pct="instanceCpuSustained"]').fill('80');
  await rules.locator('[data-alert-time="instanceCpuSustained"]').fill('5');
  await page.getByRole('button',{name:'Save changes'}).click();
  await expect(page.locator('#notice')).toContainText('Alert settings saved');
  const sent=f.alertWrites.at(-1).rules;
  expect(sent.capacityForecast).toEqual({enabled:true,thresholdDays:21});
  expect(sent.instanceCpuSustained).toEqual({enabled:true,thresholdPct:80,thresholdMinutes:5});
 }finally{await f.close();}
});
