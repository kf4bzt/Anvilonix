import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('Phones get a bottom bar and a More sheet; the sidebar strip is gone',async({page})=>{
 const f=await startLogDashboard({live:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width:390,height:844});await enter(page,f,'#overview');
  const bar=page.locator('#mobile-tabs');await expect(bar).toBeVisible();
  await expect(page.locator('aside nav')).toBeHidden();
  await expect(bar.locator('a.active')).toHaveText('Overview');await expect(bar.getByRole('link',{name:'Infra'})).toBeVisible();
  await bar.getByRole('link',{name:'Infra'}).click();await expect(page).toHaveURL(/#infrastructure$/);await expect(bar.locator('a.active')).toHaveAttribute('aria-current','page');
  await bar.getByRole('button',{name:'More'}).click();
  const sheet=page.locator('#mobile-more');await expect(sheet).toBeVisible();await expect(sheet.locator('.sheet-grid a')).toHaveCount(12);
  await sheet.getByRole('link',{name:'Protection'}).click();await expect(sheet).toBeHidden();await expect(page).toHaveURL(/#protection$/);
  await bar.getByRole('button',{name:'More'}).click();await sheet.getByRole('button',{name:'Command palette'}).click();await expect(page.locator('#command-palette')).toBeVisible();await page.keyboard.press('Escape');
  // The last content is not hidden behind the bar.
  const covered=await page.evaluate(()=>{window.scrollTo(0,document.body.scrollHeight);const f=document.querySelector('footer').getBoundingClientRect(),b=document.getElementById('mobile-tabs').getBoundingClientRect();return f.top<b.top;});
  expect(covered).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('Desktop: no bottom bar, shared headers on Topology and Jarvis, no Health tab, readable text',async({page})=>{
 const f=await startLogDashboard({live:true,topology:'cluster'});try{
  await enter(page,f,'#topology');
  await expect(page.locator('#mobile-tabs')).toBeHidden();
  await expect(page.locator('.page-heading h1')).toHaveText('Infrastructure topology');await expect(page.locator('#content h1')).toHaveCount(1);
  await page.goto(f.url+'/workspace/#assistant');await expect(page.locator('.page-heading h1')).toHaveText('Jarvis');await expect(page.locator('#content h1')).toHaveCount(1);
  await expect(page.locator('[data-jarvis-settings]')).toBeVisible();
  await page.goto(f.url+'/workspace/#infrastructure');await page.locator('[data-instance="lab"][data-name="web"]').first().click();
  await expect(page.locator('#instance-tabs [data-tab="health"]')).toHaveCount(0);
  await expect(page.locator('#instance-body [data-native-readings]')).toBeVisible();
  // No visible text below 10px anywhere on the page.
  const tiny=await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(e=>e.offsetParent&&e.childNodes.length&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())&&parseFloat(getComputedStyle(e).fontSize)<10).map(e=>e.className||e.tagName).slice(0,5));
  expect(tiny).toEqual([]);
 }finally{await page.close();await f.close();}
});
