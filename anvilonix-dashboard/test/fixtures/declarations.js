import {createHash} from 'node:crypto';
export function declarationMemory(){
 let rows=[{id:'app',label:'Frontend',url:'',dependsOn:['inst:web']}],counter=0;const writes=[];
 const revision=()=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 return{writes,rows:()=>structuredClone(rows),change(){rows[0].label='Externally changed';},async request(path,options={}){
  if(!path.includes('/topology/services'))return undefined;
  if(!options.method||options.method==='GET')return{schemaVersion:1,revision:revision(),services:structuredClone(rows)};
  const body=JSON.parse(options.body);if(body.expectedRevision!==revision())throw Object.assign(Error('stale'),{status:412,upstreamMessage:'Declarations changed.'});
  const id=path.split('/').pop();writes.push({method:options.method,body});
  if(options.method==='DELETE'){rows=rows.filter(r=>r.id!==id);return{ok:true};}
  const row={id:options.method==='POST'?'created-'+(++counter):id,label:body.label,url:body.url,dependsOn:body.dependsOn};
  if(options.method==='POST')rows.push(row);else rows=rows.map(r=>r.id===id?row:r);return row;
 }};
}
