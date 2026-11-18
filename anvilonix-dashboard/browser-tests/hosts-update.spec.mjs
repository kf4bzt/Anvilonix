import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f){await page.goto(f.url+'/workspace/#hosts');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
const backgroundRefresh=page=>page.evaluate(()=>document.getElementById('refresh').click());
async function setUp(h,member,address){const row=h.locator('tr').filter({hasText:member});await row.locator('input[name^="addr:"]').fill(address);await row.getByRole('button',{name:'Fetch host key'}).click();await row.getByRole('button',{name:'Trust this key'}).click();await expect(h).toContainText(`${member} is set up`);}

for(const width of [1440,390])test(`OS update: review blocks on problems, then a confirmed rolling run is followed to the end at ${width}px`,async({page})=>{
 test.setTimeout(90000);
 const f=await startLogDashboard({hosts:true}),dialogs=[],errors=[];page.on('dialog',d=>{dialogs.push(d.message());d.dismiss();});page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f);
  const h=page.locator('[data-hosts]');
  await setUp(h,'member-a','10.0.0.1');await setUp(h,'member-b','10.0.0.2');
  await h.getByRole('button',{name:'Scan all'}).click();await expect(h.locator('[role="alert"]').first()).toContainText('1 host could not be scanned');
  // The review lists the plan but refuses to start while member-b's scan fails.
  await h.getByRole('button',{name:'Update OS…'}).click();
  const u=h.locator('[data-hosts-update]');
  await expect(u).toContainText('Cannot start yet');await expect(u).toContainText('member-b: the last scan failed');
  await expect(u.getByRole('button',{name:'Start update'})).toHaveCount(0);
  await u.getByRole('button',{name:'Close'}).click();
  // Fixed and rescanned: the review is ready and needs the connection name.
  f.hostsRunner.fixMemberB();await h.getByRole('button',{name:'Scan all'}).click();await expect(h.locator('[role="status"]')).toContainText('Scan finished.');
  await h.getByRole('button',{name:'Update OS…'}).click();
  await expect(u).toContainText('One member at a time: evacuate');
  await expect(u.locator('tr').filter({hasText:'member-a'})).toContainText('12 (3 security)');
  await expect(u.locator('tr').filter({hasText:'member-a'})).toContainText('Online');
  await expect(u.locator('tr').filter({hasText:'member-a'})).toContainText('gitlab');await expect(u).toContainText('While member-a is updated, these instances stop: gitlab.');
  await u.locator('[name="confirm-update"]').fill('Synthetic');
  await backgroundRefresh(page);await expect(u.locator('[name="confirm-update"]')).toHaveValue('Synthetic');
  await u.getByRole('button',{name:'Start update'}).click();await expect(h.locator('[role="alert"]').first()).toContainText('Type Synthetic lab to confirm');
  await u.locator('[name="confirm-update"]').fill('Synthetic lab');await u.getByRole('button',{name:'Start update'}).click();
  // The run panel follows progress and the log until it finishes.
  const run=h.locator('[data-hosts-run]');
  await expect(run).toContainText('OS update · Synthetic lab');await expect(run).toContainText('Running');
  await expect(run.locator('.hosts-progress li').filter({hasText:'member-a'})).toContainText('Rebooting',{timeout:20000});
  await expect(h.getByRole('button',{name:'Update OS…'})).toBeDisabled();
  await expect(run).toContainText('Every host was updated.',{timeout:40000});
  await expect(run.locator('.hosts-progress')).not.toContainText('Waiting');
  await expect(run.locator('[data-hosts-log]')).toContainText('ANVILONIX host-done member-b');
  expect(f.hostsCalls.find(c=>c.path==='/api/runs/os-update').body).toEqual({connection:'lab',revision:expect.stringMatching(/^rev-/),skip:[],user:'alice'});
  // Recent runs lists it; closing the panel and viewing it again reloads the log.
  await run.getByRole('button',{name:'Close'}).click();await expect(h.locator('[data-hosts-run]')).toHaveCount(0);
  const recent=h.locator('.panel').filter({hasText:'Recent runs'});await expect(recent).toContainText('OS update');await expect(recent).toContainText('Finished');
  await recent.getByRole('button',{name:'View'}).click();await expect(h.locator('[data-hosts-log]')).toContainText('host-start member-a');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(dialogs).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('OS update: stop after this host finishes the current host and stops',async({page})=>{
 test.setTimeout(90000);
 const f=await startLogDashboard({hosts:true});try{
  await enter(page,f);const h=page.locator('[data-hosts]');
  await setUp(h,'member-a','10.0.0.1');await setUp(h,'member-b','10.0.0.2');
  f.hostsRunner.fixMemberB();await h.getByRole('button',{name:'Scan all'}).click();await expect(h.locator('[role="status"]')).toContainText('Scan finished.');
  await h.getByRole('button',{name:'Update OS…'}).click();
  const u=h.locator('[data-hosts-update]');await u.locator('[name="confirm-update"]').fill('Synthetic lab');await u.getByRole('button',{name:'Start update'}).click();
  const run=h.locator('[data-hosts-run]');
  await run.getByRole('button',{name:'Stop after this host'}).click();
  await expect(run).toContainText('Stopping after the current host');
  await expect(run).toContainText('Stopped as requested. Hosts it did not reach are unchanged.',{timeout:40000});
  await expect(run.locator('.hosts-progress li').filter({hasText:'member-a'})).toContainText('Done');
  await expect(run.locator('.hosts-progress li').filter({hasText:'member-b'})).toContainText('Waiting');
 }finally{await page.close();await f.close();}
});

test('OS update: a review that cannot be prepared stays open with its reason',async({page})=>{
 const f=await startLogDashboard({hosts:true});try{
  await enter(page,f);const h=page.locator('[data-hosts]');
  await expect(h).toContainText('Anvilonix Hosts 0.2.0');
  await setUp(h,'member-a','10.0.0.1');
  f.hostsRunner.removePlans();
  await h.getByRole('button',{name:'Update OS…'}).click();
  const u=h.locator('[data-hosts-update]');
  await expect(u).toContainText('The review could not be prepared: Anvilonix Hosts does not support this yet. Update it to the latest version.');
  await page.evaluate(()=>document.getElementById('refresh').click());await expect(u).toContainText('could not be prepared');
  await u.getByRole('button',{name:'Close'}).click();await expect(h.locator('[data-hosts-update]')).toHaveCount(0);
 }finally{await page.close();await f.close();}
});

test('Incus upgrade: review targets one version for every member, then the run is followed to the end',async({page})=>{
 test.setTimeout(90000);
 const f=await startLogDashboard({hosts:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await enter(page,f);const h=page.locator('[data-hosts]');
  await setUp(h,'member-a','10.0.0.1');await setUp(h,'member-b','10.0.0.2');
  f.hostsRunner.fixMemberB();await h.getByRole('button',{name:'Scan all'}).click();await expect(h.locator('[role="status"]')).toContainText('Scan finished.');
  // The OS update review says plainly that Incus is not part of it.
  await h.getByRole('button',{name:'Update OS…'}).click();
  const u=h.locator('[data-hosts-update]');await expect(u).toContainText('Incus itself is not upgraded here');
  await u.getByRole('button',{name:'Cancel'}).click();
  await h.getByRole('button',{name:'Upgrade Incus…'}).click();
  await expect(u).toContainText('Incus upgrade to 6.19');await expect(u).toContainText('Nothing is evacuated');
  await expect(u.locator('tr').filter({hasText:'member-a'})).toContainText('6.18');await expect(u.locator('tr').filter({hasText:'member-a'})).toContainText('6.19');
  await expect(u).toContainText('Running instances keep running');
  await u.locator('[name="confirm-update"]').fill('Synthetic lab');await u.getByRole('button',{name:'Start Incus upgrade'}).click();
  const run=h.locator('[data-hosts-run]');
  await expect(run).toContainText('Incus upgrade to 6.19 · Synthetic lab');await expect(run).toContainText('Runs on every member at once');
  await expect(run.getByRole('button',{name:'Stop after this host'})).toHaveCount(0);
  await expect(run).toContainText('Every host runs Incus 6.19.',{timeout:40000});
  expect(f.hostsCalls.find(c=>c.path==='/api/runs/incus-upgrade').body).toEqual({connection:'lab',revision:expect.stringMatching(/^incus-/),skip:[],user:'alice'});
  await expect(h.locator('.panel').filter({hasText:'Recent runs'})).toContainText('Incus upgrade 6.19');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
