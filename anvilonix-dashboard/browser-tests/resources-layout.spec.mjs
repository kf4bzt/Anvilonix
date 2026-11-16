import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
for(const viewport of [{width:1440,height:900},{width:768,height:600},{width:390,height:700},{width:320,height:568}])test(`resource actions remain reachable at ${viewport.width}px`,async({page})=>{
 const fixture=await startLogDashboard({resources:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize(viewport);await page.goto(fixture.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await page.locator('[data-resource-inventory="lab"]').click();
  const dialog=page.locator('#workflow-dialog');await expect(dialog.getByRole('heading',{name:'Infrastructure resources',exact:true})).toBeVisible();
  for(const selector of ['[data-create-bridge]','[data-create-pool]','[data-create-resource-profile]','[data-refresh-resources]']){await expect(dialog.locator(selector)).toBeInViewport({ratio:1});await dialog.locator(selector).click({trial:true});}
  expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
  await dialog.locator('.workflow-body').evaluate(e=>{e.scrollTop=e.scrollHeight;});
  await expect(dialog.locator('[data-create-bridge]')).toBeInViewport({ratio:1});await expect(dialog.getByRole('button',{name:'Close workflow'})).toBeInViewport({ratio:1});
  await dialog.locator('[data-refresh-resources]').click();await expect(dialog.locator('[data-create-resource-profile]')).toBeInViewport({ratio:1});
  await dialog.locator('[data-resource-group="networks"] summary').click();await dialog.locator('[data-resource-group="members"] summary').click();
  const table=dialog.locator('[data-resource-group="members"] .table-wrap');await table.scrollIntoViewIfNeeded();await table.evaluate(e=>{e.scrollLeft=e.scrollWidth;});
  await expect(dialog.locator('[data-evacuate-member]')).toBeInViewport({ratio:1});await expect(dialog.locator('[data-restore-member]')).toBeInViewport({ratio:1});await dialog.locator('[data-evacuate-member]').click({trial:true});await dialog.locator('[data-restore-member]').click({trial:true});
  await dialog.locator('[data-resource-group="profiles"] summary').click();await dialog.locator('[data-resource-kind="profiles"]').click();await expect(dialog.getByRole('heading',{name:'Resource details',exact:true})).toBeVisible();
  for(const selector of ['[data-resource-back]','[data-edit-profile-resources]','[data-edit-profile-settings]']){await dialog.locator(selector).scrollIntoViewIfNeeded();await expect(dialog.locator(selector)).toBeInViewport({ratio:1});}
  await dialog.locator('[data-resource-back]').click();await expect(dialog.locator('[data-create-bridge]')).toBeInViewport({ratio:1});
  await dialog.getByRole('button',{name:'Close workflow'}).click();await expect(dialog).not.toBeVisible();expect(errors).toEqual([]);expect(fixture.calls.filter(c=>c.method!=='GET')).toEqual([]);
 }finally{await page.close();await fixture.close();}
});
