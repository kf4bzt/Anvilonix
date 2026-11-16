import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,fixture){await page.goto(fixture.url+'/workspace/#overview');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
test('overview shows source confidence, coverage and health; dismissal is reversible and does not run repairs',async({page})=>{
 const fixture=await startLogDashboard({insights:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width:390,height:844});await enter(page,fixture);const panel=page.locator('[data-insights-panel]');await expect(panel.locator('.insights-score strong')).toContainText('80');await expect(panel).toContainText('Signal coverage: 75%');await expect(panel.locator('.insights-signals>div')).toHaveCount(8);
  await panel.locator('.insights-health summary').click();await expect(panel).toContainText('8 CPU threads');await expect(panel).toContainText('default');expect(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
  await panel.getByRole('button',{name:'Dismiss',exact:true}).click();await expect(panel.locator('[data-insight-key]')).toHaveCount(0);expect(fixture.recommendationWrites).toEqual([{serverId:'lab',status:'dismissed'}]);
  await panel.locator('[data-insights-hidden]').check();await panel.getByRole('button',{name:'Reopen',exact:true}).click();await expect(panel.getByRole('button',{name:'Dismiss',exact:true})).toBeVisible();expect(fixture.recommendationWrites[1]).toEqual({serverId:'lab',status:'open'});expect(errors).toEqual([]);
  expect(fixture.calls.filter(c=>c.method!=='GET').every(c=>c.path.startsWith('/api/operations/recommendations/'))).toBe(true);
 }finally{await page.close();await fixture.close();}
});
for(const mode of ['partial','unavailable','empty'])test(`overview confidence handles ${mode} data without a false healthy score`,async({page})=>{
 const fixture=await startLogDashboard({insights:mode});try{await enter(page,fixture);const panel=page.locator('[data-insights-panel]');if(mode==='empty'){await expect(panel).toContainText('No workloads to evaluate');await expect(panel.locator('.insights-score strong')).toContainText('—');}else{await expect(panel).toContainText('Confidence unavailable');await expect(panel.locator('.insights-score')).toHaveCount(0);}if(mode==='partial'){await panel.locator('.insights-health summary').click();await expect(panel).toContainText('8 CPU threads');}expect(fixture.recommendationWrites).toHaveLength(0);}finally{await page.close();await fixture.close();}
});
test('connection switch ignores an older delayed confidence response',async({page})=>{
 const fixture=await startLogDashboard({insights:'delayed'});try{await enter(page,fixture);const panel=page.locator('[data-insights-panel]');await expect(panel).toContainText('Reading confidence');await expect.poll(()=>fixture.calls.filter(c=>c.path.endsWith('/lab/confidence')).length).toBe(1);await panel.locator('[data-insights-server]').selectOption('other');await expect(panel.locator('.insights-score strong')).toContainText('95');fixture.releaseInsights();await expect(panel.locator('[data-insights-server]')).toHaveValue('other');await expect(panel.locator('.insights-score strong')).toContainText('95');}finally{await page.close();await fixture.close();}
});
test('logout during a confidence read cannot reopen private overview data',async({page})=>{
 const fixture=await startLogDashboard({insights:'delayed'});try{await enter(page,fixture);await expect.poll(()=>fixture.calls.filter(c=>c.path.endsWith('/lab/confidence')).length).toBe(1);await page.locator('#header-signout').click();fixture.releaseInsights();await expect(page.locator('#signin')).toBeVisible();await expect(page.locator('#shell')).toBeHidden();}finally{await page.close();await fixture.close();}
});
