import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';

// The browser's push service can't be reached in tests, so the subscription is stubbed: the
// page sees a registration whose pushManager hands out a fixed FCM subscription.
const stub=({permission='default',noPush=false}={})=>{
  let active=null;
  const sub={endpoint:'https://fcm.googleapis.com/fcm/send/test-device',options:{applicationServerKey:null},toJSON(){return {endpoint:this.endpoint,keys:{p256dh:'B'+'P'.repeat(86),auth:'A'.repeat(22)}};},unsubscribe:async()=>{window.__unsubscribed=true;active=null;return true;}};
  const reg={pushManager:{getSubscription:async()=>active,subscribe:async(o)=>{window.__keyLength=new Uint8Array(o.applicationServerKey).length;sub.options.applicationServerKey=o.applicationServerKey.buffer;active=sub;return sub;}}};
  navigator.serviceWorker.getRegistration=async()=>reg;
  Notification.requestPermission=async()=>(permission==='default'?'granted':permission);
  Object.defineProperty(Notification,'permission',{get:()=>permission});
  if(noPush)delete window.PushManager;
};
async function enter(page,f){await page.goto(f.url+'/workspace/#monitoring');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}
const panelOf=page=>page.locator('.panel').filter({has:page.getByRole('heading',{name:'Push notifications'})});

for(const width of [1440,390])test(`Push notifications: turned on, tested and turned off for this device at ${width}px`,async({page})=>{
 const f=await startLogDashboard({live:true,push:'other'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:1000});await page.addInitScript(stub);await enter(page,f);
  const panel=panelOf(page);
  await expect(panel.getByRole('button',{name:'Turn on for this device'})).toBeVisible();
  const other=panel.locator('tr').filter({hasText:'Work laptop'});
  await expect(other).toContainText('Critical only');await expect(other).toContainText('Last problem: Push service answered HTTP 500');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  await panel.locator('[name="label"]').fill('My phone');await panel.locator('[name="minSeverity"]').selectOption('critical');
  await panel.getByRole('button',{name:'Turn on for this device'}).click();
  await expect(panel).toContainText('for this device: My phone');
  expect(await page.evaluate(()=>window.__keyLength)).toBe(65);
  expect(f.pushState.saved).toEqual([{endpoint:'https://fcm.googleapis.com/fcm/send/test-device',keys:{p256dh:'B'+'P'.repeat(86),auth:'A'.repeat(22)},label:'My phone',minSeverity:'critical'}]);
  await panel.getByRole('button',{name:'Send test'}).click();
  await expect(page.locator('#notice')).toContainText('Test sent');expect(f.pushState.tests.length).toBe(1);
  await panel.getByRole('button',{name:'Turn off'}).click();
  await expect(panel.getByRole('button',{name:'Turn on for this device'})).toBeVisible();
  expect(await page.evaluate(()=>window.__unsubscribed)).toBe(true);
  expect(f.pushState.devices.map(d=>d.label)).toEqual(['Work laptop']);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});

test('Push notifications: blocked notifications and browsers without push are explained',async({page})=>{
 const f=await startLogDashboard({live:true,push:true});
 try{
  await page.addInitScript(stub,{permission:'denied'});await enter(page,f);
  await expect(panelOf(page).locator('[data-push-blocked]')).toContainText('Notifications are blocked for this site');
  await page.addInitScript(stub,{noPush:true});await page.reload();
  await expect(panelOf(page).locator('[data-push-unsupported]')).toContainText('cannot receive push notifications');
 }finally{await page.close();await f.close();}
});

test('Push notifications: an older Incus Control says to update it',async({page})=>{
 const f=await startLogDashboard({live:true});
 try{await page.addInitScript(stub);await enter(page,f);await expect(panelOf(page)).toContainText('Update Incus Control to 0.2.0-alpha.72 or later for push notifications.');}
 finally{await page.close();await f.close();}
});
