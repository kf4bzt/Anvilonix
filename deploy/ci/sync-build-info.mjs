import {readFileSync,writeFileSync} from 'node:fs';
const root=new URL('../../',import.meta.url),apps=['incus-control','anvilonix-backups','anvilonix-dashboard','anvilonix-deploy','anvilonix-monitoring','anvilonix-site'];
const source=readFileSync(new URL('design-system/build-info.cjs',root)),stale=[];
for(const app of apps){const target=new URL(app+'/build-info.cjs',root);if(process.argv.includes('--check')){try{if(!source.equals(readFileSync(target)))stale.push(app);}catch{stale.push(app);}}else writeFileSync(target,source);}
if(stale.length){console.error('Stale build metadata helpers: '+stale.join(', '));process.exitCode=1;}else console.log('Verified build metadata helpers for '+apps.length+' apps.');
