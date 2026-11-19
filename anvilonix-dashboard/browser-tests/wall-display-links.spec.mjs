import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('An administrator creates a display link; a screen opens straight to the wall and stays there',async({browser})=>{
 const f=await startLogDashboard({live:true,display:true}),errors=[];
 const adminCtx=await browser.newContext(),screenCtx=await browser.newContext({viewport:{width:1920,height:1080}});
 try{
  const page=await adminCtx.newPage();page.on('pageerror',e=>errors.push(e.message));
  await enter(page,f,'#administration');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Wall displays'})});
  await expect(panel).toContainText('No wall displays yet');
  await panel.locator('[name="name"]').fill('Lab TV');await panel.getByRole('button',{name:'Create display link'}).click();
  const link=panel.locator('.display-link code');await expect(link).toContainText('/workspace/#display=');
  const url=await link.textContent();
  await expect(panel.locator('.mini-row')).toContainText('Lab TV');await expect(panel.locator('.mini-row')).toContainText('never used');
  // The screen.
  const tv=await screenCtx.newPage();tv.on('pageerror',e=>errors.push(e.message));
  await tv.goto(url.replace(/^https?:\/\/[^/]+/,f.url));
  await expect(tv.locator('[data-wall]')).toBeVisible();await expect(tv).toHaveURL(/#wall$/);
  await expect(tv.locator('[data-wall-exit]')).toHaveCount(0);await expect(tv.locator('aside')).toBeHidden();
  await expect(tv.locator('.wall-card').filter({hasText:'Needs attention'})).toContainText('web');
  await tv.evaluate(()=>{location.hash='#administration';});await expect(tv.locator('[data-wall]')).toBeVisible();
  await tv.keyboard.press('Control+k');await expect(tv.locator('#command-palette')).toHaveCount(0);
  await tv.keyboard.press('Escape');await expect(tv.locator('[data-wall]')).toBeVisible();
  // Reload: still signed in without the key in the address.
  await tv.reload();await expect(tv.locator('[data-wall]')).toBeVisible();
  // Revoke: the screen falls back to sign-in with the reason on its next refresh.
  await page.reload();await expect(panel.locator('.mini-row')).toContainText('last used');
  await panel.getByRole('button',{name:'Revoke'}).click();await panel.getByRole('button',{name:'Confirm revoke'}).click();
  await expect(page.locator('#notice')).toContainText('Display revoked');
  await tv.reload();await expect(tv.locator('#signin')).toBeVisible();
  expect(errors).toEqual([]);
 }finally{await adminCtx.close();await screenCtx.close();await f.close();}
});

test('Without a display account, Administration explains the one-time setup',async({page})=>{
 const f=await startLogDashboard();try{
  await enter(page,f,'#administration');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Wall displays'})});
  await expect(panel).toContainText('DISPLAY_USERNAME');await expect(panel.getByRole('button',{name:'Create display link'})).toBeDisabled();
 }finally{await page.close();await f.close();}
});
