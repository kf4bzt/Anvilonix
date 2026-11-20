import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
const signin=async(page,{code,recovery}={})=>{await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');if(code)await page.locator('#signin-form [name="code"]').fill(code);if(recovery)await page.locator('#signin-form [name="recoveryCode"]').fill(recovery);await page.locator('#signin-form button').click();};

test('Sign-in asks for the code after the password, refuses a wrong one, and accepts a recovery code',async({page})=>{
 const f=await startLogDashboard({live:true,twoFactor:'on'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#overview');
  await expect(page.locator('#signin-2fa')).toBeHidden();
  await signin(page);
  await expect(page.locator('#signin-2fa')).toBeVisible();
  await expect(page.locator('#signin-form [name="code"]')).toBeFocused();
  await expect(page.locator('#login-error')).toHaveText('');
  await page.locator('#signin-form [name="code"]').fill('000000');await page.locator('#signin-form button').click();
  await expect(page.locator('#login-error')).toContainText('That code did not work');
  await page.getByRole('link',{name:'Use a recovery code instead'}).click();
  await expect(page.locator('#signin-form [name="recoveryCode"]')).toBeFocused();
  await page.locator('#signin-form [name="recoveryCode"]').fill('abcde-fghij');await page.locator('#signin-form button').click();
  await expect(page.locator('#shell')).toBeVisible();
  await expect(page.locator('#notice')).toContainText('Recovery code used. 2 left');
  await expect(page.locator('#signin-2fa')).toBeHidden();
  expect(errors).toEqual([]);
 }finally{await f.close();}
});

test('Turning two-factor on: password, QR code and key, a code, then recovery codes shown once',async({page})=>{
 const f=await startLogDashboard({live:true,twoFactor:'off'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.goto(f.url+'/workspace/#overview');await signin(page);
  await expect(page.locator('#shell')).toBeVisible();
  await page.locator('#two-factor').click();
  const d=page.locator('#workflow-dialog');
  await expect(d).toContainText('authenticator app');
  await d.locator('[name="currentPassword"]').fill('wrong');await d.getByRole('button',{name:'Set up'}).click();
  await expect(d).toContainText('Current password incorrect');
  await d.locator('[name="currentPassword"]').fill('pw');await d.getByRole('button',{name:'Set up'}).click();
  await expect(d.locator('svg.qr-code')).toBeVisible();
  await expect(d.locator('.totp-secret')).toHaveText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
  // The QR is drawn from the server's rows: a version-4 or so grid, with finder squares.
  expect((await d.locator('path.qr-fg').getAttribute('d')).length).toBeGreaterThan(1000);
  await d.locator('[name="code"]').fill('111111');await d.getByRole('button',{name:'Turn on'}).click();
  await expect(d).toContainText('That code does not match');
  await d.locator('[name="code"]').fill('123 456');await d.getByRole('button',{name:'Turn on'}).click();
  await expect(d).toContainText('Save your recovery codes');
  await expect(d.locator('.recovery-codes li')).toHaveCount(10);
  await d.getByRole('button',{name:'I have saved them'}).click();
  await expect(d).toBeHidden();
  // Signing in again now asks for the code.
  await page.locator('#signout').click();
  await signin(page);
  await expect(page.locator('#signin-2fa')).toBeVisible();
  await page.locator('#signin-form [name="code"]').fill('123456');await page.locator('#signin-form button').click();
  await expect(page.locator('#shell')).toBeVisible();
  expect(errors).toEqual([]);
 }finally{await f.close();}
});
