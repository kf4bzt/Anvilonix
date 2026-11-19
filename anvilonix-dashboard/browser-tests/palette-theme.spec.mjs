import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await expect(page.locator('#content h1').first()).toBeVisible();}

for(const width of [1440,390])test(`Command palette finds pages, instances and actions at ${width}px`,async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#overview');
  await page.keyboard.press('Control+k');
  const p=page.locator('#command-palette');await expect(p).toBeVisible();
  await expect(p.locator('input')).toBeFocused();
  await expect(p.locator('[role=option]').first()).toContainText('Overview');
  await p.locator('input').fill('monit');await expect(p.locator('[role=option].active')).toContainText('Monitoring');
  await page.keyboard.press('Enter');await expect(p).toBeHidden();await expect(page).toHaveURL(/#monitoring$/);
  await page.keyboard.press('Control+k');await p.locator('input').fill('10.0.234');
  await expect(p.locator('[role=option].active')).toContainText('web');await expect(p.locator('[role=option].active small')).toContainText('Synthetic lab · Running · 10.0.234.73');
  await page.keyboard.press('Enter');await expect(page.locator('#instance-dialog')).toBeVisible();await expect(page.locator('#instance-title')).toHaveText('web');
  await page.locator('#close-instance').click();
  await page.keyboard.press('Control+k');await p.locator('input').fill('restart web');
  await expect(p.locator('[role=option].active')).toContainText('Restart web');
  await page.keyboard.press('Enter');await expect(page.locator('#workflow-dialog')).toContainText('Restart instance');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');await p.locator('input').fill('qqqq');await expect(p.locator('.palette-empty')).toContainText('Nothing matches');
  await page.keyboard.press('Escape');await expect(p).toBeHidden();
  await page.locator('#palette-open').click();await expect(p).toBeVisible();await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('The theme switch cycles dark, light and system, and is remembered',async({page})=>{
 const f=await startLogDashboard(),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.emulateMedia({colorScheme:'light'});await enter(page,f,'#overview');
  const html=page.locator('html'),bg=()=>page.evaluate(()=>getComputedStyle(document.body).backgroundColor);
  await expect(html).toHaveAttribute('data-theme','dark');expect(await bg()).toBe('rgb(6, 9, 19)');
  await page.locator('#theme-toggle').click();await expect(html).toHaveAttribute('data-theme','light');expect(await bg()).toBe('rgb(243, 246, 251)');
  await expect(page.locator('#theme-toggle')).toHaveAttribute('aria-label','Theme: Light. Switch to System');
  await page.reload();await expect(html).toHaveAttribute('data-theme','light');expect(await bg()).toBe('rgb(243, 246, 251)');
  await page.locator('#theme-toggle').click();await expect(html).toHaveAttribute('data-theme','system');expect(await bg()).toBe('rgb(243, 246, 251)','system follows the light device setting');
  await page.emulateMedia({colorScheme:'dark'});expect(await bg()).toBe('rgb(6, 9, 19)');
  await page.locator('#theme-toggle').click();await expect(html).toHaveAttribute('data-theme','dark');
  await page.keyboard.press('Control+k');await page.locator('#command-palette input').fill('theme light');await page.keyboard.press('Enter');await expect(html).toHaveAttribute('data-theme','light');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
