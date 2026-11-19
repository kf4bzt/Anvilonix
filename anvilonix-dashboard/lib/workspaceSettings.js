// Small workspace-wide settings an administrator sets in the Dashboard (today: the lab's
// name). Stored as JSON in the data directory, written atomically.
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';

const NAME=/^[\p{L}\p{N}][\p{L}\p{N} '&.,()_-]{0,39}$/u;
export function validLabName(value){
  if(value===''||value===null)return '';
  if(typeof value!=='string'||!NAME.test(value.trim()))throw Object.assign(new Error('Lab name: 1 to 40 letters, numbers, spaces or simple punctuation'),{statusCode:400,expose:true});
  return value.trim();
}

export function createWorkspaceSettings(dataDir){
  const file=join(dataDir,'workspace-settings.json');
  let cache=null;
  async function get(){
    if(cache)return cache;
    try{const raw=JSON.parse(await readFile(file,'utf8'));cache={labName:typeof raw.labName==='string'?raw.labName.slice(0,40):''};}
    catch{cache={labName:''};}
    return cache;
  }
  async function update({labName}){
    const next={...await get(),labName:validLabName(labName)};
    await mkdir(dirname(file),{recursive:true});
    const tmp=`${file}.${process.pid}.tmp`;
    await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600});
    await rename(tmp,file);
    cache=next;
    return next;
  }
  return {get,update};
}
