import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('Notifications: set up ntfy with a minimum severity, then send a test',async({page})=>{
 const f=await startLogDashboard({live:true,alerts:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#monitoring');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Notifications',exact:true})});
  await expect(panel).toContainText("Monitoring's service checks");
  await expect(panel).toContainText('Not configured');
  await panel.getByRole('button',{name:'Add webhook'}).click();
  // ntfy is the default format, with its hint; switching format updates the hint.
  await expect(panel.locator('[data-webhook-flavor]')).toHaveValue('ntfy');
  await expect(panel.locator('[data-webhook-hint]')).toContainText('hard-to-guess topic');
  await panel.locator('[data-webhook-flavor]').selectOption('slack');
  await expect(panel.locator('[data-webhook-hint]')).toContainText('hooks.slack.com');
  await panel.locator('[data-webhook-flavor]').selectOption('ntfy');
  await panel.locator('[data-webhook-url]').fill('https://ntfy.example.test/');
  await panel.locator('[data-webhook-confirm]').fill('ntfy.example.test');
  await panel.getByRole('button',{name:'Save webhook'}).click();
  await expect(page.locator('#notice')).toContainText('must end with the topic');
  // The form stays open after a refused save.
  await panel.locator('[data-webhook-url]').fill('https://ntfy.example.test/lab-alerts');
  await panel.locator('[data-webhook-min]').selectOption('warning');
  await panel.locator('[data-webhook-confirm]').fill('ntfy.example.test');
  await panel.getByRole('button',{name:'Save webhook'}).click();
  await expect(panel).toContainText('ntfy.example.test (ntfy, warnings and critical)');
  expect(f.alertWrites.at(-1)).toEqual({webhook:{url:'https://ntfy.example.test/lab-alerts',flavor:'ntfy',minSeverity:'warning',authHeader:''}});
  await panel.getByRole('button',{name:'Send test'}).click();
  await expect(page.locator('#notice')).toContainText('Test message delivered');
  expect(f.alertWrites.at(-1)).toBe('test');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
