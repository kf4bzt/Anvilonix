import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('Services: uptime, response time, incidents and a history chart per service',async({page})=>{
 const f=await startLogDashboard({live:true,history:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await enter(page,f,'#monitoring');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Services',exact:true})});
  const rustfs=panel.locator('tr').filter({hasText:'RustFS'}).first();
  await expect(rustfs).toContainText('99.3%');await expect(rustfs).toContainText('99.97%');await expect(rustfs).toContainText('38 ms');
  await expect(panel.locator('tr').filter({hasText:'Gitea'}).first().locator('.pill')).toHaveText('Down');
  await expect(panel.locator('.insight-critical')).toContainText('Gitea is down');
  await expect(panel).toContainText('RustFS was down for 25 min');
  await rustfs.getByRole('button',{name:'History'}).click();
  const block=panel.locator('.history');
  await expect(block.locator('figcaption').first()).toContainText('Uptime');
  await expect(block.locator('figcaption').nth(1)).toContainText('Response time');
  expect(f.historyCalls.at(-1).keys).toEqual(['service:RustFS:up','service:RustFS:latency']);
  expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('Status page: an administrator creates a link; anyone with it sees status without addresses; turning it off stops it',async({browser})=>{
 const f=await startLogDashboard({live:true,history:true}),errors=[];
 try{
  const page=await (await browser.newContext()).newPage();page.on('pageerror',e=>errors.push(e.message));
  await enter(page,f,'#administration');
  const panel=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Status page'})});
  await expect(panel).toContainText('Off');
  await panel.getByRole('button',{name:'Create link'}).click();
  const link=await panel.locator('.display-link code').textContent();
  expect(link).toMatch(/\/status\/#[A-Za-z0-9_-]{30,}$/);
  const viewer=await (await browser.newContext({viewport:{width:390,height:844}})).newPage();viewer.on('pageerror',e=>errors.push(e.message));
  await viewer.goto(link);
  await expect(viewer.locator('.banner')).toHaveText('Partial outage');
  await expect(viewer.locator('.services li').filter({hasText:'RustFS'})).toContainText('99.97%');
  await expect(viewer.locator('.services li').filter({hasText:'RustFS'})).toContainText('Maintenance until');
  await expect(viewer.locator('body')).toContainText('RustFS under maintenance');
  await expect(viewer.locator('.incident-list')).toContainText('Gitea is down');
  await expect(viewer.locator('.incident-list')).toContainText('RustFS was down for 25 min');
  const text=await viewer.locator('body').textContent();
  for(const hidden of ['10.0.0.5','git.lab','HTTP 502','Timed out','rack 2'])expect(text).not.toContain(hidden);
  await panel.getByRole('button',{name:'Turn off'}).click();
  await panel.getByRole('button',{name:'Confirm turn off'}).click();
  await expect(panel).toContainText('No link exists');
  await viewer.reload();
  await expect(viewer.locator('.error')).toContainText('not valid');
  const bad=await (await browser.newContext()).newPage();await bad.goto(f.url+'/status/');
  await expect(bad.locator('.error')).toContainText('incomplete');
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
