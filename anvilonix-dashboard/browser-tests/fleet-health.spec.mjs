import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

for(const width of [1440,390])test(`Fleet health on the overview, the browser tab and the topology map at ${width}px`,async({page})=>{
 const f=await startLogDashboard({live:true,topology:'cluster'}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#overview');
  const p=page.locator('.panel').filter({has:page.getByRole('heading',{name:'Fleet health'})});
  await expect(p.locator('.health-count.health-warn')).toContainText('1Needs attention');
  await expect(p.locator('.attention-row')).toHaveCount(1);
  await expect(p.locator('.attention-row')).toContainText('web');await expect(p.locator('.attention-row')).toContainText('Synthetic lab · Memory above 85%');
  // The browser tab: a count and the amber icon.
  await expect(page).toHaveTitle('(1) Anvilonix · Unified workspace');
  await expect(page.locator('#favicon')).toHaveAttribute('href','/workspace/favicon-warn.svg');
  expect((await page.request.get(f.url+'/workspace/favicon-warn.svg')).status()).toBe(200);
  // Open from the list, then follow the count to the filtered table.
  await p.locator('.attention-row').getByRole('button',{name:'Open'}).click();await expect(page.locator('#instance-title')).toHaveText('web');await page.locator('#close-instance').click();
  await p.locator('[data-health-attention]').first().click();
  await expect(page).toHaveURL(/#infrastructure$/);await expect(page.locator('[data-filter="attention"]')).toHaveClass(/active/);
  await expect(page.locator('.panel').filter({hasText:'Instance inventory'}).locator('tbody tr')).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  // Topology: the instance node carries its health and the reason.
  await page.goto(f.url+'/workspace/#topology');
  const node=page.locator('[data-topology-node]').filter({hasText:'web'}).first();
  await expect(node).toHaveClass(/health-warn/);await expect(node).toContainText('Memory above 85%');
  await expect(page.locator('.topology-health-key')).toContainText('Needs attention');
  await node.click();await expect(page.locator('.topology-node-health')).toHaveText('Needs attention');
  await expect(page.locator('.topology-reasons li.reason-warn')).toHaveText('Memory above 85%');
  // Signing out resets the tab.
  await page.locator('#header-signout').click();await expect(page).toHaveTitle('Anvilonix · Unified workspace');await expect(page.locator('#favicon')).toHaveAttribute('href','/workspace/favicon.svg');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('A healthy fleet shows no count in the tab and nothing to attend to',async({page})=>{
 const f=await startLogDashboard();try{
  await enter(page,f,'#overview');
  await expect(page.locator('.panel').filter({has:page.getByRole('heading',{name:'Fleet health'})})).toContainText('Nothing needs attention');
  await expect(page).toHaveTitle('Anvilonix · Unified workspace');await expect(page.locator('#favicon')).toHaveAttribute('href','/workspace/favicon.svg');
 }finally{await page.close();await f.close();}
});
