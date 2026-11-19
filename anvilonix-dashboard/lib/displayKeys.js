// Wall display keys. An administrator creates a named key; a screen that opens the
// Dashboard with it gets a read-only display session that can show only the wall display.
// Only a SHA-256 hash of each key is stored; the key itself is shown once, at creation.
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {randomBytes,randomUUID,createHash,timingSafeEqual} from 'node:crypto';

const hash=key=>createHash('sha256').update(String(key)).digest();
const NAME=/^[\p{L}\p{N}][\p{L}\p{N} '&.,()_-]{0,39}$/u;
const bad=message=>Object.assign(new Error(message),{statusCode:400,expose:true});
export const MAX_KEYS=20;

export function createDisplayKeys(dataDir,{clock=Date.now}={}){
  const file=join(dataDir,'display-keys.json');
  let cache=null,chain=Promise.resolve();
  async function load(){
    if(cache)return cache;
    try{const raw=JSON.parse(await readFile(file,'utf8'));cache=Array.isArray(raw.keys)?raw.keys.filter(k=>k&&typeof k.id==='string'&&/^[a-f0-9]{64}$/.test(k.hash)):[];}
    catch{cache=[];}
    return cache;
  }
  async function save(keys){
    await mkdir(dirname(file),{recursive:true});
    const tmp=`${file}.${process.pid}.tmp`;
    await writeFile(tmp,JSON.stringify({keys},null,2)+'\n',{mode:0o600});
    await rename(tmp,file);
    cache=keys;
  }
  // Serialise writes so concurrent creates and revokes cannot lose each other.
  const serial=fn=>{const run=chain.then(fn,fn);chain=run.catch(()=>{});return run;};
  const view=k=>({id:k.id,name:k.name,createdAt:k.createdAt,createdBy:k.createdBy,lastUsedAt:k.lastUsedAt||null});
  return {
    async list(){return (await load()).map(view);},
    create:(name,createdBy)=>serial(async()=>{
      const trimmed=typeof name==='string'?name.trim():'';
      if(!NAME.test(trimmed))throw bad('Display name: 1 to 40 letters, numbers, spaces or simple punctuation');
      const keys=await load();
      if(keys.length>=MAX_KEYS)throw bad(`At most ${MAX_KEYS} display keys; revoke one first`);
      if(keys.some(k=>k.name.toLowerCase()===trimmed.toLowerCase()))throw bad('A display with that name already exists');
      const key=randomBytes(32).toString('base64url'),record={id:randomUUID(),name:trimmed,hash:hash(key).toString('hex'),createdAt:new Date(clock()).toISOString(),createdBy:String(createdBy||'')};
      await save([...keys,record]);
      return {...view(record),key};
    }),
    revoke:id=>serial(async()=>{const keys=await load();if(!keys.some(k=>k.id===id))return false;await save(keys.filter(k=>k.id!==id));return true;}),
    async get(id){return (await load()).find(k=>k.id===id)||null;},
    // Constant-time comparison against every stored hash.
    async verify(key){
      if(typeof key!=='string'||key.length<20||key.length>100)return null;
      const h=hash(key);let found=null;
      for(const k of await load()){const stored=Buffer.from(k.hash,'hex');if(stored.length===h.length&&timingSafeEqual(stored,h))found=k;}
      return found;
    },
    // Recorded at most every 10 minutes per key, so an always-on screen does not rewrite the file constantly.
    touch:id=>serial(async()=>{const keys=await load(),k=keys.find(x=>x.id===id);if(!k)return;const now=clock();if(k.lastUsedAt&&now-Date.parse(k.lastUsedAt)<600000)return;await save(keys.map(x=>x.id===id?{...x,lastUsedAt:new Date(now).toISOString()}:x));}),
  };
}
