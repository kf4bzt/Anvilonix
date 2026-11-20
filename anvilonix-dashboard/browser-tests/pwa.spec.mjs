import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

test('Installable app: manifest and icons, a service worker, and an offline page',async({browser})=>{
 const f=await startLogDashboard({live:true});
 try{
  const ctx=await browser.newContext(),page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(f.url+'/workspace/#overview');
  const href=await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest=await page.evaluate(async h=>{const r=await fetch(h);return {type:r.headers.get('content-type'),body:await r.json()};},href);
  expect(manifest.type).toContain('application/manifest+json');
  expect(manifest.body).toMatchObject({name:'Anvilonix',start_url:'/workspace/',display:'standalone'});
  for(const icon of manifest.body.icons){const r=await page.request.get(f.url+icon.src);expect(r.status()).toBe(200);expect(r.headers()['content-type']).toBe('image/png');}
  expect((await page.request.get(f.url+'/workspace/apple-touch-icon.png')).status()).toBe(200);
  // The worker registers on a secure origin (127.0.0.1 counts) and takes over the page.
  await page.evaluate(()=>navigator.serviceWorker.ready);
  expect(await page.evaluate(async()=>(await navigator.serviceWorker.getRegistration('/workspace/'))?.active?.scriptURL)).toContain('/workspace/sw.js');
  await expect(page.locator('#install-app')).toBeHidden();
  // Sign in with "Keep me signed in": a 7-day cookie.
  await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');
  await page.locator('#signin-form [name="remember"]').check();
  await page.locator('#signin-form button').click();
  await expect(page.locator('#shell')).toBeVisible();
  const cookie=(await ctx.cookies()).find(c=>c.name==='anvilonix-dashboard');
  expect(cookie.expires*1000-Date.now()).toBeGreaterThan(6.9*86400000);
  // Offline: the page is not cached; the worker shows the offline page instead of a browser error.
  await page.reload();await page.evaluate(()=>navigator.serviceWorker.ready);
  await ctx.setOffline(true);
  await page.goto(f.url+'/workspace/').catch(()=>{});
  await expect(page.locator('h1')).toHaveText("You're offline");
  await ctx.setOffline(false);
  await page.getByRole('link',{name:'Try again'}).click();
  await expect(page.locator('#shell')).toBeVisible();
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
