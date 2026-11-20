// The shared status page: one link at a time, created and revoked by an administrator.
// Only a SHA-256 hash of the key is stored (status-page.json); the key is shown once.
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';

const hash=key=>createHash('sha256').update(String(key)).digest();
export function createStatusPage(dataDir,{clock=Date.now}={}){
  const file=join(dataDir,'status-page.json');
  let cache;
  async function load(){
    if(cache!==undefined)return cache;
    try{const raw=JSON.parse(await readFile(file,'utf8'));cache=raw&&/^[a-f0-9]{64}$/.test(raw.hash)?raw:null;}catch{cache=null;}
    return cache;
  }
  async function save(value){
    await mkdir(dirname(file),{recursive:true});
    const tmp=`${file}.${process.pid}.tmp`;
    await writeFile(tmp,JSON.stringify(value||{})+'\n',{mode:0o600});await rename(tmp,file);
    cache=value;
  }
  return {
    async get(){const c=await load();return c?{enabled:true,createdAt:c.createdAt,createdBy:c.createdBy}:{enabled:false};},
    // A new link replaces the old one, which stops working.
    async create(createdBy){const key=randomBytes(24).toString('base64url');await save({hash:hash(key).toString('hex'),createdAt:new Date(clock()).toISOString(),createdBy:String(createdBy||'')});return key;},
    async revoke(){await save(null);},
    async verify(key){
      const c=await load();
      if(!c||typeof key!=='string'||key.length<20||key.length>100)return false;
      const a=hash(key),b=Buffer.from(c.hash,'hex');
      return a.length===b.length&&timingSafeEqual(a,b);
    },
  };
}
