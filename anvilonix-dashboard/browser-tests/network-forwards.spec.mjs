import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function openForwards(page,f){
 await page.goto(f.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
 await page.locator('[data-resource-inventory="lab"]').click();const dialog=page.locator('#workflow-dialog');
 await expect(dialog).toContainText('Expand a section');
 // The inventory can re-render once after opening; re-open the group until the row shows.
 const group=dialog.locator('[data-resource-group="networks"]'),row=dialog.locator('[data-resource-kind="networks"][data-resource-name="incusbr0"]');
 await expect(async()=>{if(!(await group.evaluate(e=>e.open)))await group.locator('summary').click();await expect(row).toBeVisible({timeout:1000});}).toPass({timeout:15000});
 await row.scrollIntoViewIfNeeded();await row.click();
 await dialog.locator('[data-network-forwards]').click();await expect(dialog.getByRole('heading',{name:'Port forwards',exact:true})).toBeVisible();
 return dialog;
}
for(const width of [1440,390,320])test(`port forwards list and add form stay usable at ${width}px`,async({page})=>{
 const f=await startLogDashboard({resources:true,forwards:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});const dialog=await openForwards(page,f);
  await expect(dialog).toContainText('192.168.1.50 tcp/8080');await expect(dialog).toContainText('10.0.0.5:80');
  await expect(dialog.locator('[name="target"]')).toBeVisible();
  expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
test('adding a forward goes through a review and exact confirmation',async({page})=>{
 const f=await startLogDashboard({resources:true,forwards:true});try{
  const dialog=await openForwards(page,f);
  await dialog.locator('[name="listenAddress"]').fill('192.168.1.51');await dialog.locator('[name="listenPort"]').fill('2222');
  await dialog.locator('[name="targetAddress"]').fill('10.0.0.7');await dialog.locator('[name="targetPort"]').fill('22');
  await dialog.locator('[name="target"]').selectOption('member-with-a-long-infrastructure-hostname');
  await dialog.getByRole('button',{name:'Review forward'}).click();
  await expect(dialog.getByRole('heading',{name:'Review new forward'})).toBeVisible();await expect(dialog).toContainText('Creates a new forward for this listen address');
  expect(f.calls.some(c=>c.method==='POST'&&c.path.endsWith('/forwards'))).toBe(false);
  await dialog.locator('[name="confirm"]').fill('192.168.1.51 tcp/2222');await dialog.getByRole('button',{name:'Add forward'}).click();
  await expect(page.locator('#notice')).toContainText('Operation recorded');
  await expect.poll(()=>f.calls.filter(c=>c.method==='POST'&&c.path==='/api/servers/lab/networks/incusbr0/forwards').length).toBe(1);
 }finally{await page.close();await f.close();}
});
test('a conflicting forward is refused at review',async({page})=>{
 const f=await startLogDashboard({resources:true,forwards:true});try{
  const dialog=await openForwards(page,f);
  await dialog.locator('[name="listenAddress"]').fill('192.168.1.50');await dialog.locator('[name="listenPort"]').fill('8080');
  await dialog.locator('[name="targetAddress"]').fill('10.0.0.9');await dialog.locator('[name="targetPort"]').fill('80');
  await dialog.locator('[name="target"]').selectOption('member-with-a-long-infrastructure-hostname');
  await dialog.getByRole('button',{name:'Review forward'}).click();await expect(dialog.locator('.form-error')).toContainText('already forwarded');
 }finally{await page.close();await f.close();}
});
