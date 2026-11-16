import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function openImages(page,fixture){
 await page.goto(fixture.url+'/workspace/#infrastructure');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await page.locator('[data-local-images="lab"]').click();
}
test('local image cleanup displays protected images and confirms exactly the reviewed deletion',async({page})=>{
 const fixture=await startLogDashboard({imageCleanup:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await openImages(page,fixture);await expect(page.getByRole('cell',{name:'Has aliases',exact:true})).toBeVisible();await expect(page.getByRole('cell',{name:'Eligible cached image',exact:true})).toBeVisible();
  await page.locator('[data-review-image-cleanup]').click();await expect(page.getByText('Remove exactly 1 cached image(s)',{exact:false})).toBeVisible();await expect(page.getByRole('cell',{name:'Has aliases',exact:true})).toHaveCount(0);
  await page.locator('[name="confirmName"]').fill('wrong');await page.getByRole('button',{name:'Delete reviewed cached images'}).click();await expect(page.getByText('Confirm the exact connection name')).toBeVisible();expect(fixture.imageWrites).toHaveLength(0);
  await page.locator('[name="confirmName"]').fill('Synthetic lab');await page.getByRole('button',{name:'Delete reviewed cached images'}).click();await expect.poll(()=>fixture.imageWrites.length).toBe(1);expect(fixture.imageWrites[0].fingerprints).toEqual(['a'.repeat(64)]);expect(errors).toEqual([]);
 }finally{await page.close();await fixture.close();}
});
for(const mode of ['empty','busy'])test(`local image cleanup has no delete action for ${mode} inventory`,async({page})=>{
 const fixture=await startLogDashboard({imageCleanup:mode});try{await openImages(page,fixture);await expect(page.getByRole('heading',{name:'Local images',exact:true})).toBeVisible();await expect(page.locator('[data-review-image-cleanup]')).toHaveCount(0);expect(fixture.imageWrites).toHaveLength(0);}finally{await page.close();await fixture.close();}
});
