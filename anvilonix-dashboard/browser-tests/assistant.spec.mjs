import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f){await page.goto(f.url+'/workspace/#assistant');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await expect(page.locator('[data-jarvis]')).toBeVisible();}
for(const width of [1440,390,320])test(`Jarvis streams a reply safely and approves a proposal at ${width}px`,async({page})=>{
 const f=await startLogDashboard({assistant:true}),dialogs=[],errors=[];page.on('dialog',d=>{dialogs.push(d.message());d.dismiss();});page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f);
  const box=page.locator('[data-jarvis-form] textarea');await expect(box).toBeEnabled();
  await box.fill('Is web running?');await box.press('Enter');
  const reply=page.locator('.jarvis-message.assistant').last();
  await expect(reply).toContainText('web is stopped.');await expect(reply.locator('p strong').first()).toHaveText('web');
  await expect(reply.locator('img')).toHaveCount(0);await expect(reply).toContainText('<img src=x onerror=alert(1)>');
  await expect(reply.locator('.jarvis-proposal')).toContainText('Start instance web');
  expect(f.assistantCalls[0]).toEqual({path:'/api/assistant/chat/stream',body:{messages:[{role:'user',content:'Is web running?'}]}});
  await reply.getByRole('button',{name:'Approve'}).click();
  await expect(reply).toContainText('Done: Start instance web · Instance web started.');
  expect(f.assistantCalls.at(-1)).toEqual({path:'/api/assistant/actions/proposal-0123456789abcdef/approve',body:{}});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  await page.reload();await expect(page.locator('[data-jarvis]')).toBeVisible();await expect(page.locator('.jarvis-message.assistant').last()).toContainText('Done: Start instance web');
  expect(dialogs).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
// Same path as the 30-second timer: a refresh that does not move focus.
const backgroundRefresh=page=>page.evaluate(()=>document.getElementById('refresh').click());
test('a background refresh keeps the unsent message and unsaved settings',async({page})=>{
 const f=await startLogDashboard({assistant:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await enter(page,f);
  const box=page.locator('[data-jarvis-form] textarea');await expect(box).toBeEnabled();
  await box.click();await page.keyboard.type('Which instances are');
  await backgroundRefresh(page);await expect(page.locator('[data-jarvis-form] textarea')).toHaveValue('Which instances are');
  await expect(page.locator('[data-jarvis-form] textarea')).toBeFocused();
  await page.keyboard.type(' stopped?');await expect(page.locator('[data-jarvis-form] textarea')).toHaveValue('Which instances are stopped?');
  await page.locator('[data-jarvis-settings]').click();const model=page.locator('[data-jarvis-config] [name="model"]');await expect(model).toBeVisible();
  await model.fill('draft-model');await backgroundRefresh(page);
  await expect(page.locator('[data-jarvis-config] [name="model"]')).toHaveValue('draft-model');
  await expect(page.locator('[data-jarvis-form] textarea')).toHaveValue('Which instances are stopped?');
  await page.locator('[data-jarvis-form] textarea').press('Enter');
  await expect(page.locator('.jarvis-message.assistant').last()).toContainText('web is stopped.');await expect(page.locator('[data-jarvis-form] textarea')).toHaveValue('');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
