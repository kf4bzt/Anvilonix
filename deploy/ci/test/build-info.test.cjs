const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {writeBuildInfo}=require('../../../design-system/build-info.cjs');
test('image metadata records only package identity, full commit and actual public palette hash',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'build-info-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'public'));fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'test-app',version:'1.2.3',secret:'never-copy'}));fs.writeFileSync(path.join(root,'public/anvilonix-palette.css'),'palette');fs.writeFileSync(path.join(root,'.env'),'SESSION_SECRET=never-copy');
 const data=writeBuildInfo({root,revision:'a'.repeat(40),builtAt:'2026-11-16T00:00:00Z'});assert.deepEqual(data,{schemaVersion:1,app:'test-app',version:'1.2.3',revision:'a'.repeat(40),builtAt:'2026-11-16T00:00:00.000Z',paletteSha256:crypto.createHash('sha256').update('palette').digest('hex')});assert.ok(!fs.readFileSync(path.join(root,'public/build-info.json'),'utf8').includes('never-copy'));assert.equal(fs.statSync(path.join(root,'public/build-info.json')).mode&0o777,0o644);
 assert.equal(writeBuildInfo({root,revision:'unknown'}).revision,null);assert.throws(()=>writeBuildInfo({root,revision:'short'}),/full Git/);fs.unlinkSync(path.join(root,'public/anvilonix-palette.css'));assert.throws(()=>writeBuildInfo({root}),/ENOENT/);
});
test('every frontend Dockerfile generates metadata before dropping privileges and CI passes the commit',()=>{
 const apps=['incus-control','anvilonix-backups','anvilonix-dashboard','anvilonix-deploy','anvilonix-monitoring','anvilonix-site'],root=path.resolve(__dirname,'../../..');
 for(const app of apps){const docker=fs.readFileSync(path.join(root,app,'Dockerfile'),'utf8');assert.ok(docker.indexOf('RUN node build-info.cjs')<docker.indexOf('\nUSER '));assert.ok(docker.includes('ARG ANVILONIX_BUILD_REVISION=unknown'));}
 assert.match(fs.readFileSync(path.join(root,'deploy/ci/build-image.sh'),'utf8'),/--build-arg "ANVILONIX_BUILD_REVISION=\$CI_COMMIT_SHA"/);
});
test('the shared generator produces valid identities and palette hashes for every real frontend package',t=>{
 const root=path.resolve(__dirname,'../../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'suite-build-info-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 for(const app of ['incus-control','anvilonix-backups','anvilonix-dashboard','anvilonix-deploy','anvilonix-monitoring','anvilonix-site']){
  const dir=path.join(temp,app);fs.mkdirSync(path.join(dir,'public'),{recursive:true});fs.copyFileSync(path.join(root,app,'package.json'),path.join(dir,'package.json'));fs.copyFileSync(path.join(root,app,'public/anvilonix-palette.css'),path.join(dir,'public/anvilonix-palette.css'));
  const helper=require(path.join(root,app,'build-info.cjs')),metadata=helper.writeBuildInfo({root:dir,revision:'a'.repeat(40)});assert.equal(metadata.app,app);assert.equal(metadata.paletteSha256,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'design-system/anvilonix-palette.css'))).digest('hex'));
 }
});
