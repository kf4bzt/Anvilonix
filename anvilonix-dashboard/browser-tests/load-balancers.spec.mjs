import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function openBalancers(page,f){
 await page.goto(f.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
 await page.locator('[data-resource-inventory="lab"]').click();const dialog=page.locator('#workflow-dialog');
 await expect(dialog).toContainText('Expand a section');await dialog.locator('[data-load-balancers]').click();
 await expect(dialog.getByRole('heading',{name:'Load balancers',exact:true})).toBeVisible();return dialog;
}
for(const width of [1440,390,320])test(`load balancer list, health and editor stay usable at ${width}px`,async({page})=>{
 const f=await startLogDashboard({resources:true,loadBalancers:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});const dialog=await openBalancers(page,f);
  await expect(dialog).toContainText('edge-lb');await expect(dialog).toContainText('web :80 (http) → 2 backend(s)');
  await dialog.locator('[data-lb-health="0"]').click();await expect(dialog).toContainText('Ready');
  await expect(dialog.locator('.pill.good',{hasText:'10.0.0.11:8080 UP'})).toBeVisible();await expect(dialog.locator('.pill.bad',{hasText:'10.0.0.12:8080 DOWN'})).toBeVisible();
  expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
  await dialog.locator('[data-lb-edit="0"]').click();await expect(dialog.locator('[name="f0-backends"]')).toHaveValue('10.0.0.11:8080\n10.0.0.12:8080');
  await dialog.locator('[data-lb-add-frontend]').click();await expect(dialog.locator('fieldset.lb-frontend')).toHaveCount(2);await expect(dialog.locator('[name="f0-backends"]')).toHaveValue('10.0.0.11:8080\n10.0.0.12:8080');
  expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
test('creating a load balancer reviews the generated HAProxy file before anything is created',async({page})=>{
 const f=await startLogDashboard({resources:true,loadBalancers:true});try{
  const dialog=await openBalancers(page,f);await dialog.locator('[data-lb-create]').click();
  await dialog.locator('[name="name"]').fill('api-lb');await dialog.locator('[name="f0-backends"]').fill('10.0.0.11:8080');
  await dialog.getByRole('button',{name:'Review configuration'}).click();
  await expect(dialog.getByRole('heading',{name:'Review new load balancer'})).toBeVisible();await expect(dialog.locator('pre.lb-config')).toContainText('server s1 10.0.0.11:8080');
  expect(f.calls.some(c=>c.method==='POST'&&c.path==='/api/servers/lab/loadbalancers')).toBe(false);
  await dialog.locator('[name="confirmName"]').fill('api-lb');await dialog.getByRole('button',{name:'Create load balancer'}).click();
  await expect(page.locator('#notice')).toContainText('Operation recorded');
  await expect.poll(()=>f.calls.filter(c=>c.method==='POST'&&c.path==='/api/servers/lab/loadbalancers').length).toBe(1);
 }finally{await page.close();await f.close();}
});
test('an invalid backend line is explained without leaving the editor',async({page})=>{
 const f=await startLogDashboard({resources:true,loadBalancers:true});try{
  const dialog=await openBalancers(page,f);await dialog.locator('[data-lb-create]').click();
  await dialog.locator('[name="name"]').fill('api-lb');await dialog.locator('[name="f0-backends"]').fill('web.lan:80');
  await dialog.getByRole('button',{name:'Review configuration'}).click();await expect(dialog.locator('.form-error')).toContainText('must be address:port');
  await expect(dialog.locator('[name="f0-backends"]')).toBeVisible();
 }finally{await page.close();await f.close();}
});
