import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

for(const width of [1440,390])test(`First run: trust, connect, check and dismiss at ${width}px`,async({page})=>{
 const f=await startLogDashboard({fresh:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f,'#overview');
  const setup=page.locator('[data-first-run]');
  await expect(page.locator('#content h1')).toHaveText('Set up Anvilonix');
  const commands=setup.locator('[data-first-run-commands]');
  await expect(commands).toContainText("cat > anvilonix-control.crt <<'CERT'");
  await expect(commands).toContainText('-----BEGIN CERTIFICATE-----');
  await expect(commands).toContainText('incus config trust add-certificate anvilonix-control.crt --name anvilonix-control');
  await expect(setup).toContainText('cc:cc:cc');
  await expect(setup.locator('[data-first-run-step="2"]')).toContainText('incus info | grep certificate_fingerprint');
  await expect(setup.locator('[data-integration="deploy"]')).toContainText('Not added');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  // Register: the existing Connect Incus form, fingerprint entered by hand.
  await setup.getByRole('button',{name:'＋ Connect Incus'}).click();
  const dialog=page.locator('dialog[open]');
  await dialog.locator('[name="name"]').fill('Lab');await dialog.locator('[name="apiUrl"]').fill('https://10.0.0.1:8443');await dialog.locator('[name="fingerprint"]').fill('d'.repeat(64));
  await dialog.getByRole('button',{name:'Register connection'}).click();
  // The overview returns with the shorter checklist.
  const list=page.locator('[data-first-run-checklist]');
  await expect(list).toContainText('Finish setting up');await expect(page.locator('[data-first-run]')).toHaveCount(0);
  await list.getByRole('button',{name:'Run Connection Doctor'}).click();
  await page.locator('dialog[open]').getByRole('button',{name:'Run checks'}).click();
  await expect(page.locator('dialog[open]')).toContainText('The Incus API responded.');
  await page.locator('dialog[open] [aria-label="Close workflow"]').click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  // Dismiss, then reopen from Administration.
  await list.getByRole('button',{name:'Dismiss'}).click();await expect(list).toHaveCount(0);
  await page.goto(f.url+'/workspace/#administration');await page.getByRole('button',{name:'Getting started'}).click();
  await expect(page.locator('[data-first-run-checklist]')).toContainText('Finish setting up');
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('An existing install never sees the first-run page',async({page})=>{
 const f=await startLogDashboard();try{
  await enter(page,f,'#overview');
  await expect(page.locator('#content h1')).toHaveText('Workspace overview');await expect(page.locator('[data-first-run]')).toHaveCount(0);
 }finally{await page.close();await f.close();}
});
