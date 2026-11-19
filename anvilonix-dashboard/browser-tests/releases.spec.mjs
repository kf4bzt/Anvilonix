import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,fixture){await page.goto(fixture.url+'/workspace/#administration');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
for(const width of [1440,390])test(`app releases show identity, unknown builds and explicit comparison at ${width}px`,async({page})=>{
 const fixture=await startLogDashboard({releases:'legacy'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:900});await enter(page,fixture);const panel=page.locator('[data-releases-panel]');await expect(panel.locator('tbody tr')).toHaveCount(6);
  await expect(panel.locator('[data-release-app="control"] code').first()).toHaveText('a'.repeat(12));await expect(panel.locator('[data-release-app="control"] code').first()).toHaveAttribute('title','a'.repeat(40));await expect(panel.locator('[data-release-app="deploy"]')).toContainText('Build metadata unavailable');await expect(panel.locator('[data-release-app="deploy"]')).toContainText('App reachable');
  await expect(panel.locator('[data-release-app="control"]')).toContainText('Matches Dashboard');await expect(panel.locator('[data-release-app="monitoring"]')).toContainText('Differs from Dashboard');await expect(panel).not.toContainText('Differs from target');await expect(panel).not.toContainText('do-not-copy');
  await panel.locator('[name="revision"]').fill('a'.repeat(40));await panel.getByRole('button',{name:'Compare release',exact:true}).click();await expect(panel.locator('[data-release-app="control"]')).toContainText('Matches target');await expect(panel.locator('[data-release-app="monitoring"]')).toContainText('Differs from target');await expect(panel.locator('[data-release-app="deploy"]')).not.toContainText('Matches target');
  expect(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);await panel.locator('[data-release-clear]').click();await expect(panel).not.toContainText('Differs from target');
  const probes=fixture.calls.filter(c=>c.path==='/healthz').length;await panel.locator('[data-release-refresh]').click();await expect.poll(()=>fixture.calls.filter(c=>c.path==='/healthz').length).toBeGreaterThan(probes);expect(errors).toEqual([]);expect(fixture.calls.filter(c=>c.method!=='GET')).toEqual([]);
 }finally{await page.close();await fixture.close();}
});
