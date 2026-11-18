import {test,expect} from '@playwright/test';
import {startLogDashboard} from './helpers/logs.mjs';
async function enter(page,f){await page.goto(f.url+'/workspace/#gitops');await page.locator('#signin-form [name="username"]').fill('alice');await page.locator('#signin-form [name="password"]').fill('pw');await page.locator('#signin-form button').click();await expect(page.locator('[data-gitops]')).toBeVisible();}
// Same path as the 30-second timer: a refresh that does not move focus.
const backgroundRefresh=page=>page.evaluate(()=>document.getElementById('refresh').click());
for(const width of [1440,390])test(`GitOps settings, drift review, file editor and audit at ${width}px`,async({page})=>{
 const f=await startLogDashboard({gitops:true}),dialogs=[],errors=[];page.on('dialog',d=>{dialogs.push(d.message());d.dismiss();});page.on('pageerror',e=>errors.push(e.message));try{
  await page.setViewportSize({width,height:900});await enter(page,f);
  const g=page.locator('[data-gitops]');
  await expect(g.locator('.gitops-status')).toContainText('Not synced yet');
  await expect(g.locator('[data-gitops-sync]')).toBeDisabled();await expect(g.locator('.gitops-sync-hint')).toContainText('Save a repository URL');
  // Repository settings: a half-typed form survives a background refresh.
  await g.locator('[name="url"]').fill('https://git.example.test/lab/infra.git');
  await backgroundRefresh(page);await expect(g.locator('[name="url"]')).toHaveValue('https://git.example.test/lab/infra.git');
  await g.locator('[name="token"]').fill('glpat-TESTVALUE');const enable=g.getByLabel('Enable GitOps for this connection');expect((await enable.boundingBox()).width).toBeGreaterThanOrEqual(18);await enable.check();
  await g.getByRole('button',{name:'Save settings'}).click();
  await expect(g).toContainText('Repository settings saved.');await expect(g.locator('[name="token"]')).toHaveValue('');
  await expect(g).toContainText('(stored; leave blank to keep it)');await expect(g.locator('[data-gitops-sync]')).toBeEnabled();await expect(g.locator('.gitops-sync-hint')).toHaveCount(0);
  expect(f.gitopsCalls.find(c=>c.method==='PUT'&&c.path==='/api/gitops/config/lab').body).toMatchObject({url:'https://git.example.test/lab/infra.git',enabled:true,token:'glpat-TESTVALUE'});
  // Sync, then review drift.
  await g.locator('[data-gitops-sync]').click();await expect(g).toContainText('2 differences to review in Drift.');
  await g.locator('[data-gitops-tab="drift"]').click();
  const update=g.locator('.gitops-drift').filter({hasText:'web'}),del=g.locator('.gitops-drift.destructive');
  await expect(update.locator('table')).toContainText('cpu');await expect(update.locator('table')).toContainText('2');
  await update.getByRole('button',{name:'Approve'}).click();await expect(g).toContainText('Applied: Update "web"');
  await del.getByRole('button',{name:'Approve'}).click();await expect(g.locator('[role="alert"]')).toContainText('Type old to confirm deleting it');
  await del.locator('input').fill('old');await del.getByRole('button',{name:'Approve'}).click();
  await expect(g).toContainText('No drift.');
  // Files: edit, keep the draft through a refresh, push.
  await g.locator('[data-gitops-tab="files"]').click();await expect(g.locator('table')).toContainText('web');
  await g.locator('[data-gitops-edit="instance"][data-name="web"]').click();
  const yaml=g.locator('[name="content"]');await expect(yaml).toHaveValue(/cpu: "2"/);
  await yaml.fill('name: web\ntype: container\nimage: debian/12/cloud\ncpu: "4"\n');
  await backgroundRefresh(page);await expect(g.locator('[name="content"]')).toHaveValue(/cpu: "4"/);await expect(g.locator('[name="content"]')).toBeFocused();
  await g.getByRole('button',{name:'Commit and push'}).click();await expect(g).toContainText('Pushed web.');
  // A new file without a name line gets one added.
  await g.locator('[data-gitops-new="profile"]').click();await g.locator('[name="name"]').fill('small');
  await g.getByRole('button',{name:'Commit and push'}).click();await expect(g).toContainText('Pushed small.');
  expect(f.gitopsCalls.filter(c=>c.method==='PUT'&&c.path==='/api/gitops/config/lab/file').at(-1).body.content).toMatch(/^name: small\n/);
  // Revert reports Control's reason; removing needs the name typed back.
  await g.locator('[data-gitops-revert="instance"][data-name="web"]').click();await g.getByRole('button',{name:'Revert file'}).click();
  await expect(g.locator('[role="alert"]')).toContainText('no previous version');
  await g.locator('[data-gitops-delete="profile"][data-name="small"]').click();await g.getByRole('button',{name:'Remove file'}).click();
  await expect(g.locator('[role="alert"]')).toContainText('Type small to confirm');
  await g.locator('[name="confirm-file"]').fill('small');await g.getByRole('button',{name:'Remove file'}).click();
  await expect(g).toContainText('Removed small from the repository.');await expect(g.locator('table')).not.toContainText('small');
  // Audit shows GitOps activity only.
  await g.locator('[data-gitops-tab="audit"]').click();
  await expect(g.locator('table')).toContainText('gitops.file.update');await expect(g.locator('table')).toContainText('update_instance_config.viaGitOps');await expect(g.locator('table')).not.toContainText('instance.start');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  expect(dialogs).toEqual([]);expect(errors).toEqual([]);
 }finally{await page.close();await f.close();}
});
