import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)?v:null;
const palette=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)?v:null;
const version=v=>typeof v==='string'&&/^[0-9A-Za-z.+-]{1,64}$/.test(v)?v:null;
export function releaseMetadata(raw,app){
  if(raw?.schemaVersion!==1||typeof raw.app!=='string')throw Error('Build metadata unavailable');
  if(raw.app!==app)throw Object.assign(new Error('Unexpected application'),{code:'wrong-app'});
  if(!version(raw.version)||(raw.revision!==null&&!sha(raw.revision))||(raw.paletteSha256!==null&&!palette(raw.paletteSha256)))throw Error('Invalid build metadata');
  return {version:version(raw.version),revision:sha(raw.revision),paletteSha256:palette(raw.paletteSha256),builtAt:typeof raw.builtAt==='string'&&Number.isFinite(Date.parse(raw.builtAt))?new Date(raw.builtAt).toISOString():null};
}
export function localBuildInfo(){
  try{return JSON.parse(readFileSync(new URL('../public/build-info.json',import.meta.url),'utf8'));}
  catch{
    const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
    return {schemaVersion:1,app:pkg.name,version:pkg.version,revision:null,builtAt:null,paletteSha256:createHash('sha256').update(readFileSync(new URL('../public/anvilonix-palette.css',import.meta.url))).digest('hex')};
  }
}
export function createReleaseReader({targets,readLocal=localBuildInfo,clock=Date.now}){
  const sessions=new WeakMap();
  async function row(target,session){
    const base={id:target.id,name:target.name,app:target.app,health:'unavailable',metadata:'unavailable',version:null,revision:null,paletteSha256:null,builtAt:null};
    if(target.id==='dashboard'){try{return {...base,health:'ok',metadata:'available',...releaseMetadata(readLocal(),target.app)};}catch{return {...base,health:'ok'};}}
    const request=target.request?.(session);if(!request)return {...base,health:'unconfigured',metadata:'unconfigured'};
    const probe=path=>Promise.resolve().then(()=>request(path,{timeoutMs:5000}));
    const [h,m]=await Promise.allSettled([probe('/healthz'),probe('/build-info.json')]);
    if(h.status==='fulfilled'&&(h.value?.ok===true||h.value?.status==='ok')){
      const identity=h.value.app||h.value.service;base.health=identity&&identity!==target.app?'unexpected-app':'ok';base.version=version(h.value.version);
    }
    if(m.status==='fulfilled')try{Object.assign(base,releaseMetadata(m.value,target.app),{metadata:'available'});}catch(e){if(e.code==='wrong-app')base.metadata='unexpected-app';}
    return base;
  }
  async function get(session,{force=false}={}){
    let state=sessions.get(session);if(!state){state={data:null,at:null,pending:null};sessions.set(session,state);}
    if(state.pending)return state.pending;if(!force&&state.data&&clock()-state.at<30000)return state.data;
    state.pending=Promise.all(targets.map(t=>row(t,session))).then(apps=>{const data={checkedAt:new Date(clock()).toISOString(),paletteReference:apps.find(a=>a.id==='dashboard')?.paletteSha256||null,apps};state.data=data;state.at=clock();return data;}).finally(()=>{state.pending=null;});return state.pending;
  }
  return {get};
}
