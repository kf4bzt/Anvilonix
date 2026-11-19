import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('An administrator names the lab; it shows in the sidebar, tab and wall display',async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await enter(page,f,'#administration');
  const form=page.locator('[data-workspace-form]');
  await form.locator('[name="labName"]').fill('<bad>');await form.getByRole('button',{name:'Save'}).click();await expect(page.locator('#notice')).toContainText('Lab name');
  await form.locator('[name="labName"]').fill("Tim's Sec Lab");await form.getByRole('button',{name:'Save'}).click();
  await expect(page.locator('#notice')).toContainText("Lab name saved: Tim's Sec Lab.");
  await expect(page.locator('#brand-tagline')).toHaveText("TIM'S SEC LAB");
  await expect(page).toHaveTitle(/Tim's Sec Lab · Anvilonix$/);
  await page.goto(f.url+'/workspace/#wall');await expect(page.locator('.wall-brand')).toContainText("Tim's Sec Lab");
  // Saved server-side: a fresh sign-in sees it too.
  await page.context().clearCookies();await page.goto(f.url+'/workspace/#overview');await page.reload();await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await expect(page.locator('#brand-tagline')).toHaveText("TIM'S SEC LAB");
  // Dialog headers no longer carry the ANVILONIX / ... label.
  await page.keyboard.press('Control+k');await page.locator('#command-palette input').fill('restart web');await page.keyboard.press('Enter');
  await expect(page.locator('#workflow-dialog .drawer-top .eyebrow')).toBeHidden();
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('"What\'s new" stays quiet on a first visit and appears once after an update',async({page})=>{
 const f=await startLogDashboard();try{
  await enter(page,f,'#overview');await expect(page.locator('#content h1')).toBeVisible();
  await expect(page.locator('#whats-new')).toHaveCount(0);
  const version=await page.evaluate(()=>localStorage.getItem('anvilonix.seenVersion'));expect(version).toMatch(/^\d+\.\d+\.\d+/);
  await page.evaluate(()=>localStorage.setItem('anvilonix.seenVersion','0.27.0'));await page.reload();
  const card=page.locator('#whats-new');await expect(card).toContainText(`Updated to ${version}`);
  await card.getByRole('button',{name:"What's new"}).click();
  const d=page.locator('#whats-new-dialog');await expect(d).toBeVisible();await expect(d.locator('.whats-new-release h3').first()).toContainText(version);
  await expect(d.locator('.whats-new-release h3')).not.toContainText(['0.27.0']);
  await d.getByRole('button',{name:'Close'}).click();
  expect(await page.evaluate(()=>localStorage.getItem('anvilonix.seenVersion'))).toBe(version);
  await page.reload();await expect(page.locator('#content h1')).toBeVisible();await expect(page.locator('#whats-new')).toHaveCount(0);
 }finally{await page.close();await f.close();}
});
