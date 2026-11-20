import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('History charts: the instance overview and Monitoring details show CPU and memory history with ranges',async({page})=>{
 const f=await startLogDashboard({live:true,history:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await enter(page,f,'#infrastructure');
  await page.locator('[data-instance="lab"][data-name="web"]').first().click();
  const block=page.locator('#instance-body .history');
  await expect(block.locator('.history-chart')).toHaveCount(2);
  await expect(block.locator('figcaption').first()).toContainText('CPU');
  await expect(block.locator('figcaption').nth(1)).toContainText('Memory');
  await expect(block.locator('[data-history-range="24h"]')).toHaveAttribute('aria-pressed','true');
  // The workload's series, by its Monitoring id.
  expect(f.historyCalls[0]).toEqual({range:'24h',keys:['workload:["lab","default","web"]:cpu','workload:["lab","default","web"]:memory']});
  // A gap in the data is drawn as a separate segment.
  expect((await block.locator('.history-line').first().getAttribute('d')).match(/M/g).length).toBe(2);
  await expect(block.locator('svg').first()).toHaveAttribute('aria-label',/CPU, last 24 hours: average [\d.]+ cores, peak/);
  // Hover shows the value at that time.
  const svg=block.locator('svg').first(),box=await svg.boundingBox();
  await page.mouse.move(box.x+box.width*0.97,box.y+box.height*0.5);
  await expect(block.locator('.history-readout').first()).toContainText('avg');
  await block.locator('[data-history-range="7d"]').click();
  await expect(block.locator('[data-history-range="7d"]')).toHaveAttribute('aria-pressed','true');
  await expect(block).toContainText('15-MINUTE POINTS');
  expect(f.historyCalls.at(-1).range).toBe('7d');
  // The page's own refresh keeps the chart and does not refetch within a minute.
  const calls=f.historyCalls.length;
  await page.waitForTimeout(1200);
  expect(f.historyCalls.length).toBe(calls);
  await page.keyboard.press('Escape');
  // Monitoring: a node's details show host CPU and memory percent.
  await page.goto(f.url+'/workspace/#monitoring');
  await page.locator('[data-monitor-node="node-a"]').first().click();
  const node=page.locator('#monitor-dialog .history');
  await expect(node.locator('.history-chart')).toHaveCount(2);
  await expect(node.locator('svg').first()).toHaveAttribute('aria-label',/CPU, last 24 hours: average [\d.]+%/);
  expect(f.historyCalls.at(-1).keys).toEqual(['node:node-a:cpu','node:node-a:memory']);
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
