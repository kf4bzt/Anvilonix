import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,fixture){await page.goto(fixture.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await page.locator('.operation-panel [data-operation-history]').click();await expect(page.getByRole('heading',{name:'Operation history',exact:true})).toBeVisible();}
test('history paginates and filters, while details preserve uncertain snapshot outcomes',async({page})=>{
 const fixture=await startLogDashboard({diagnostics:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width:390,height:844});await enter(page,fixture);const dialog=page.locator('#workflow-dialog');await expect(dialog).toContainText('30 matching record(s)');await expect(dialog.locator('.operation-history-row')).toHaveCount(25);
  await dialog.getByRole('button',{name:'Next page',exact:true}).click();await expect(dialog).toContainText('Page 2');await expect(dialog.locator('.operation-history-row')).toHaveCount(5);
  await dialog.locator('[name="status"]').selectOption('needs-attention');await dialog.locator('[name="query"]').fill('web');await dialog.getByRole('button',{name:'Apply filters',exact:true}).click();await expect(dialog).toContainText('2 matching record(s)');
  await dialog.locator('[data-operation-id="snapshot-diagnostic"]').click();await expect(dialog).toContainText('not still running in a retry queue');await expect(dialog).toContainText('HTTP 404');await dialog.locator('[data-operation-observe]').click();await expect(dialog.locator('[data-operation-observation]')).toContainText('matching snapshot is currently listed');await expect(dialog.locator('[data-operation-observation]')).toContainText('historical status is unchanged');
  expect(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);await dialog.locator('[data-operation-history-back]').click();await expect(dialog.locator('[name="status"]')).toHaveValue('needs-attention');await expect(dialog).toContainText('2 matching record(s)');
  await dialog.locator('[data-operation-id="legacy-diagnostic"]').click();await expect(dialog).toContainText('older record has no saved snapshot name/identity');await expect(dialog.locator('[data-operation-observe]')).toHaveCount(0);await expect(dialog).not.toContainText('private-request');expect(errors).toEqual([]);expect(fixture.calls.filter(c=>c.method!=='GET')).toEqual([]);
 }finally{await page.close();await fixture.close();}
});
for(const [mode,expected] of [['missing','not currently listed'],['replaced','does not match the recorded identity']])test(`snapshot diagnostics report ${mode} without retrying the operation`,async({page})=>{
 const fixture=await startLogDashboard({diagnostics:mode});try{await enter(page,fixture);const dialog=page.locator('#workflow-dialog');await dialog.locator('[data-operation-id="snapshot-diagnostic"]').click();await dialog.locator('[data-operation-observe]').click();await expect(dialog.locator('[data-operation-observation]')).toContainText(expected);await dialog.locator('[data-operation-detail-refresh]').click();await expect(dialog).toContainText('needs-attention');expect(fixture.calls.filter(c=>c.method!=='GET')).toEqual([]);}finally{await page.close();await fixture.close();}
});
test('a changed connection disables snapshot attribution',async({page})=>{
 const fixture=await startLogDashboard({diagnostics:'connection-changed'});try{await enter(page,fixture);const dialog=page.locator('#workflow-dialog');await dialog.locator('[data-operation-id="snapshot-diagnostic"]').click();await expect(dialog).toContainText('original connection cannot currently be verified');await expect(dialog.locator('[data-operation-observe]')).toHaveCount(0);}finally{await page.close();await fixture.close();}
});
