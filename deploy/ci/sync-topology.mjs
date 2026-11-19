import {readFileSync,writeFileSync} from 'node:fs';
const root=new URL('../../',import.meta.url);
for(const name of ['topologyGraph.js','topologyAlertContext.js']){
 const source=readFileSync(new URL('incus-control/shared/'+name,root));
 const target=new URL('anvilonix-dashboard/public/workspace/'+name,root);
 if(process.argv.includes('--check')){if(!source.equals(readFileSync(target)))throw new Error('Stale Dashboard topology helper: '+name);}
 else writeFileSync(target,source);
}
