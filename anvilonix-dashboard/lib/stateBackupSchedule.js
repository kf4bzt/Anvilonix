const validNs=v=>typeof v==='string'&&/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(v);
const stamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toISOString():null;
export async function readStateBackupSchedule(get,namespace,clock=Date.now){
 if(!namespace)return null;if(!validNs(namespace))throw Error('Invalid state backup namespace');
 try{
  const [cm,cron]=await Promise.all([get(`/api/v1/namespaces/${namespace}/configmaps/anvilonix-state-backups-status`),get(`/apis/batch/v1/namespaces/${namespace}/cronjobs/anvilonix-state-backups`)]);
  const j=JSON.parse(cm.data?.['journal.json']),p=j.policy,s=cron.spec;
  if(p?.version!==1||p.target!=='default'||p.schedule!=='20 4 * * *'||p.timeZone!=='America/Chicago'||p.retain!==7||!Array.isArray(p.apps)||p.apps.length!==4||s?.schedule!==p.schedule||s.timeZone!==p.timeZone||s.jobTemplate?.spec?.template?.spec?.serviceAccountName!=='anvilonix-state-backups')throw Error('Unexpected policy');
  const names={'dashboard':['anvilonix-dashboard','anvilonix-workspace-data'],'deploy':['anvilonix-deploy','anvilonix-deploy-data'],'control':['incus-control','incus-control-data'],'backups':['anvilonix-backups','anvilonix-backups-state']},seen=new Set();
  const apps=p.apps.map(a=>{const n=names[a.id];if(!n||seen.has(a.id)||a.namespace!==n[0]||!(a.pvc===n[1]||(a.id==='control'&&/^incus-control-data-recovered-[0-9]{8}$/.test(a.pvc))||(a.id==='backups'&&/^anvilonix-backups-state-recovered-[0-9]{8}$/.test(a.pvc)))||!validNs(a.volume))throw Error('Unreviewed policy source');seen.add(a.id);const r=j.apps?.[a.id],lastSuccess=r?.volume===a.volume?stamp(r.lastSuccess):null;return {id:a.id,namespace:a.namespace,pvc:a.pvc,volume:a.volume,lastSuccess,stale:!lastSuccess||clock()-Date.parse(lastSuccess)>36*3600000}});
  const enabled=s.suspend!==true,state=['starting','checkpointing','backed-up','complete','failed','recovered','not-run'].includes(j.state)?j.state:'unknown';
  return {status:enabled?'active':'suspended',enabled,schedule:p.schedule,timeZone:p.timeZone,retain:7,state,lastRunAt:stamp(j.lastRunAt),apps,message:state==='failed'||state==='recovered'?'Scheduled checkpoint needs attention; inspect the worker job.':'Application checkpoints run serially; seven scheduled backups are retained per app. Manual backups are preserved.'};
 }catch{return {status:'unavailable',enabled:false,apps:[],message:'Application backup schedule status unavailable; coverage records remain separate.'}}
}
