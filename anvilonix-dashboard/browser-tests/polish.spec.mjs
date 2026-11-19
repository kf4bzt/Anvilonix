import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f,hash){await page.goto(f.url+'/workspace/'+hash);await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();}

test('Loading placeholders, notifications, sorting, shortcuts, readable dates and template icons',async({page})=>{
 const f=await startLogDashboard({live:true,topology:'cluster'}),errors=[];page.on('pageerror',e=>errors.push(e.message));try{
  await page.goto(f.url+'/workspace/#infrastructure');
  await expect(page.locator('#content .skeleton')).toHaveAttribute('aria-busy','true');
  await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();
  await expect(page.locator('#content .skeleton')).toHaveCount(0);
  // Sorting: headers are buttons with aria-sort; clicking flips the direction.
  const th=page.locator('th[aria-sort]').filter({hasText:'CPU'});
  await expect(th).toHaveAttribute('aria-sort','none');
  await th.getByRole('button').click();await expect(page.locator('th[aria-sort]').filter({hasText:'CPU'})).toHaveAttribute('aria-sort','descending');
  await page.locator('th[aria-sort]').filter({hasText:'CPU'}).getByRole('button').click();await expect(page.locator('th[aria-sort]').filter({hasText:'CPU'})).toHaveAttribute('aria-sort','ascending');
  await expect(page.locator('th[aria-sort]').filter({hasText:'INSTANCE'})).toHaveAttribute('aria-sort','none');
  // Notifications: icon, kind, close button.
  await page.evaluate(()=>document.getElementById('refresh').click());
  await page.locator('#theme-toggle').focus();
  await page.keyboard.press('Control+k');await page.locator('#command-palette input').fill('restart web');await page.keyboard.press('Enter');
  await page.locator('#workflow-dialog').getByRole('button',{name:/Restart/}).last().click();
  const n=page.locator('#notice');await expect(n).toBeVisible();await expect(n).toHaveClass(/notice-success/);await expect(n.locator('svg.icon')).toHaveCount(1);
  await n.getByRole('button',{name:'Dismiss'}).click();await expect(n).toBeHidden();
  // Shortcuts dialog with "?", also from the palette.
  await page.locator('body').click({position:{x:5,y:300}});await page.keyboard.press('Shift+?');
  const d=page.locator('#shortcuts-dialog');await expect(d).toBeVisible();await expect(d).toContainText('Open the command palette');await page.keyboard.press('Escape');await expect(d).toBeHidden();
  await page.keyboard.press('Control+k');await page.locator('#command-palette input').fill('shortcuts');await page.keyboard.press('Enter');await expect(d).toBeVisible();await page.keyboard.press('Escape');
  // Readable dates: topology's snapshot time is relative, full date on hover.
  await page.goto(f.url+'/workspace/#topology');
  const t=page.locator('.topology-workspace time.relative-time').first();await expect(t).toHaveText(/just now|min ago/);await expect(t).toHaveAttribute('datetime',/^\d{4}-\d{2}-\d{2}T/);
  await expect(page.locator('.topology-workspace')).not.toContainText(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  // Template icons are drawn, not emoji.
  await page.goto(f.url+'/workspace/#deploy');await expect(page.locator('.template-icon svg.icon').first()).toBeVisible();
  await expect(page.locator('.template-icon').first()).not.toContainText(/\p{Extended_Pictographic}/u);
  expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
