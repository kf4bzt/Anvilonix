// Control ↔ Dashboard parity audit. Lists every route Incus Control declares and looks for
// evidence that the Dashboard's server code calls it. Evidence is a path fragment (the static
// segments after a route's last parameter), not proof of full coverage, and HTTP methods are
// not distinguished. `--check` fails when a Control route has no evidence and is not in the
// reviewed allowlist, so new Control routes must be wired into the Dashboard or explained.
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROUTE=/\b(?:router|app)\.(get|post|put|patch|delete)\(\s*(['`])(\/[^'`]*)\2/g;
const template=v=>v.replace(/\$\{[^}]*\}/g,':x');

export function controlRoutes(files){
 const routes=new Map();
 for(const [file,text] of files)for(const m of text.matchAll(ROUTE)){
  const path=template(m[3]).replace(/:[A-Za-z]+/g,':x'),key=`${m[1].toUpperCase()} ${path}`;
  if(!routes.has(key))routes.set(key,{method:m[1].toUpperCase(),path,file});
 }
 return [...routes.values()].sort((a,b)=>a.path.localeCompare(b.path)||a.method.localeCompare(b.method));
}
// Static fragment that a caller must spell out: the segments after the last parameter, or,
// for a route ending in a parameter, the segment before it followed by that parameter.
export function fragment(path){
 const parts=path.split('/').filter(Boolean),last=parts.findLastIndex(p=>p===':x');
 if(last<0)return '/'+parts.join('/');
 const tail=parts.slice(last+1);if(tail.length)return '/'+tail.join('/');
 const prev=parts.slice(0,last).findLastIndex(p=>p===':x');
 return '/'+parts.slice(prev+1,last).join('/')+'/:x';
}
// Dashboard server code with its own route declarations removed, so a Dashboard route that
// mirrors a Control path is not mistaken for a call to Control.
export function dashboardText(files){
 return files.map(([,text])=>template(text.replace(ROUTE,''))).join('\n');
}
const escape=v=>v.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
// Paths are often split across a helper prefix and a literal (`checkpointPath(…)+'/preview'`),
// so each static segment of the fragment must follow a slash and end at a non-name character.
// A quote prefix is accepted only for a multi-segment fragment (`'images/local'`): a bare quoted
// word such as 'forwards' is usually a field name, not a path.
export function evidence(route,text){
 const f=fragment(route.path),segments=f.split('/').filter(s=>s&&s!==':x');
 if(!segments.length)return false;
 const end='(?![A-Za-z0-9_-])',seen=s=>new RegExp(`/${escape(s)}${end}`).test(text);
 if(segments.length>1&&new RegExp(`['"\`/]${escape(f.slice(1))}${end}`).test(text))return true;
 return segments.every(seen);
}
export function audit({control,dashboard,allowlist}){
 const text=dashboardText(dashboard),rows=controlRoutes(control).map(r=>{
  const key=`${r.method} ${r.path}`;return {...r,key,covered:evidence(r,text),allowed:allowlist[key]??null};
 });
 const keys=new Set(rows.map(r=>r.key));
 return {rows,covered:rows.filter(r=>r.covered),allowed:rows.filter(r=>!r.covered&&r.allowed),gaps:rows.filter(r=>!r.covered&&!r.allowed),
  staleAllowlist:Object.keys(allowlist).filter(k=>!keys.has(k)||rows.find(r=>r.key===k).covered)};
}

function walk(dir,keep){return readdirSync(dir).flatMap(name=>{const p=join(dir,name);if(name==='node_modules')return [];return statSync(p).isDirectory()?walk(p,keep):keep(p)?[p]:[];});}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const root=fileURLToPath(new URL('../../',import.meta.url)),read=p=>[relative(root,p),readFileSync(p,'utf8')];
 const control=[...walk(join(root,'incus-control/routes'),p=>p.endsWith('.js')),join(root,'incus-control/server.js')].map(read);
 const dashboard=[...walk(join(root,'anvilonix-dashboard/lib'),p=>p.endsWith('.js')),...['app.js','server.js','sso-client.js'].map(f=>join(root,'anvilonix-dashboard',f))].map(read);
 const allowlist=JSON.parse(readFileSync(new URL('./parity-allowlist.json',import.meta.url),'utf8')).routes;
 const r=audit({control,dashboard,allowlist});
 if(process.argv.includes('--json'))console.log(JSON.stringify({covered:r.covered.length,allowed:r.allowed.length,gaps:r.gaps.map(g=>g.key),staleAllowlist:r.staleAllowlist,rows:r.rows},null,2));
 else{
  console.log(`Control routes: ${r.rows.length} · Dashboard evidence: ${r.covered.length} · allowlisted: ${r.allowed.length} · gaps: ${r.gaps.length}`);
  const groups=new Map();for(const row of r.allowed){const reason=row.allowed;groups.set(reason,[...(groups.get(reason)||[]),row.key]);}
  for(const [reason,keys] of groups)console.log(`\n${reason} (${keys.length})\n  ${keys.join('\n  ')}`);
  if(r.gaps.length)console.log(`\nNo Dashboard evidence and not allowlisted (${r.gaps.length})\n  ${r.gaps.map(g=>`${g.key}  [${g.file}]`).join('\n  ')}`);
  if(r.staleAllowlist.length)console.log(`\nAllowlist entries that are covered or no longer declared (${r.staleAllowlist.length})\n  ${r.staleAllowlist.join('\n  ')}`);
  console.log('\nEvidence is a path-fragment match in Dashboard server code; methods are not distinguished.');
 }
 if(process.argv.includes('--check')&&(r.gaps.length||r.staleAllowlist.length))process.exit(1);
}
