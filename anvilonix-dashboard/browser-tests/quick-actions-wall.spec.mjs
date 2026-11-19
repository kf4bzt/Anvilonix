import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('Instance rows offer quick actions that open the reviewed dialogs',async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await enter(page,f,'#infrastructure');
  const row=page.locator('.panel').filter({hasText:'Instance inventory'}).locator('tbody tr').first();
  const actions=row.locator('.row-actions');
  await expect(actions).toHaveCSS('opacity','0');
  await row.hover();await expect(actions).toHaveCSS('opacity','1');
  await expect(row.getByRole('button',{name:'Terminal web'})).toBeVisible();await expect(row.getByRole('button',{name:'Start web',exact:true})).toHaveCount(0);
  await row.getByRole('button',{name:'Restart web'}).click();
  await expect(page.locator('#workflow-dialog')).toContainText('Restart instance');await expect(page.locator('#instance-dialog')).not.toBeVisible();
  await page.keyboard.press('Escape');
  await row.hover();await row.getByRole('button',{name:'Snapshots web'}).click();await expect(page.locator('#workflow-dialog')).toContainText('Local snapshots');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

for(const width of [1920,390])test(`Wall display shows fleet health full screen without the workspace chrome at ${width}px`,async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:width>1000?1080:844});await enter(page,f,'#overview');
  await page.goto(f.url+'/workspace/#wall');
  const wall=page.locator('[data-wall]');await expect(wall).toBeVisible();
  await expect(page.locator('aside')).toBeHidden();await expect(page.locator('.main-shell>header')).toBeHidden();await expect(page.locator('#mobile-tabs')).toBeHidden();
  await expect(wall.locator('.wall-count.health-warn strong')).toHaveText('1');
  await expect(wall.locator('.wall-card').filter({hasText:'Needs attention'})).toContainText('web');
  await expect(wall.locator('.wall-card').filter({hasText:'Needs attention'})).toContainText('Synthetic lab · Memory above 85%');
  await expect(wall.locator('.wall-card').filter({hasText:'Active alerts'})).toContainText('Memory above 85%');
  await expect(wall.locator('.wall-card').filter({hasText:'Connections'})).toContainText('1 running of 1');
  await expect(wall.locator('.wall-card').filter({hasText:'Backups'})).toContainText('Backups not added');
  await expect(wall.locator('[data-wall-clock]')).toHaveText(/\d/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  await page.keyboard.press('Escape');await expect(page).toHaveURL(/#overview$/);await expect(page.locator('aside')).toBeVisible();
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('The wall display opens from the overview and the palette',async({page})=>{
 const f=await startLogDashboard({live:true});try{
  await enter(page,f,'#overview');
  await page.getByRole('link',{name:'Wall display'}).click();await expect(page.locator('[data-wall]')).toBeVisible();
  await page.locator('[data-wall-exit]').click();await expect(page).toHaveURL(/#overview$/);
  await page.keyboard.press('Control+k');await page.locator('#command-palette input').fill('wall');await page.keyboard.press('Enter');await expect(page.locator('[data-wall]')).toBeVisible();
 }finally{await page.close();await f.close();}
});
