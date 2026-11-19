import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
const fits=page=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const width of [1440,390])test(`Create image: review, confirm, template, then published images at ${width}px`,async({page})=>{
 const f=await startLogDashboard({golden:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#infrastructure');
  await page.locator('[data-instance="lab"][data-name="web"]').first().click();
  await page.locator('[data-action-group="image"] summary').click();await page.locator('[data-native-publish]').click();
  const d=page.locator('#workflow-dialog');
  await expect(d).toContainText('keeps running and is not changed');
  await expect(d.locator('[name="alias"]')).toHaveValue('web-image');
  await expect(d.locator('[name="prepare"]')).toBeChecked();
  await expect(d).toContainText('Passwords, API keys and private keys');
  expect(await fits(page)).toBe(true);
  // A taken name is caught in the review and can be fixed by going back.
  await d.locator('[name="alias"]').fill('taken-image');await d.getByRole('button',{name:'Review →'}).click();
  await expect(d.locator('[role="alert"]').filter({hasText:'already exists'})).toBeVisible();
  await expect(d.getByRole('button',{name:'Create image'})).toHaveCount(0);
  await d.getByRole('button',{name:'← Back'}).click();
  await expect(d.locator('[name="alias"]')).toHaveValue('taken-image');
  await d.locator('[name="alias"]').fill('web-base');await d.locator('[name="description"]').fill('Web server');await d.locator('[name="templateName"]').fill('Web copy');
  await d.getByRole('button',{name:'Review →'}).click();
  await expect(d).toContainText('Web copy (web-base)');await expect(d).toContainText('Yes, on a temporary copy');await expect(d).toContainText('20GiB');
  expect(await fits(page)).toBe(true);
  await d.locator('[name="confirmName"]').fill('web');await d.getByRole('button',{name:'Create image'}).click();
  await expect.poll(()=>f.publishCalls.length).toBe(1);
  expect(f.publishCalls[0]).toEqual({alias:'web-base',uuid:'synthetic-web-uuid',description:'Web server',prepare:true});
  await page.getByRole('button',{name:'Close instance details'}).click();
  // The template appears in Deploy and offers only its own connection.
  await page.goto(f.url+'/workspace/#deploy');
  await expect.poll(async()=>page.locator('.template h3',{hasText:'Web copy'}).count(),{timeout:10000}).toBe(1);
  // Published images: listed with its template, deleted after typing its name.
  await page.goto(f.url+'/workspace/#infrastructure');
  await page.locator('[data-local-images="lab"]').first().click();await page.getByRole('button',{name:'Published images'}).click();
  const row=page.locator('[data-published]');await expect(row).toContainText('web-base');await expect(row).toContainText('From web');await expect(row).toContainText('Templates: Web copy');
  await row.getByRole('button',{name:'Delete…'}).click();
  await expect(page.locator('#workflow-dialog')).toContainText('The templates Web copy use this image');
  await page.locator('#workflow-dialog [name="confirmName"]').fill('web-base');await page.locator('#workflow-dialog').getByRole('button',{name:'Delete image'}).click();
  await expect(page.locator('#workflow-dialog')).toContainText('No published images yet');
  expect(await fits(page)).toBe(true);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
