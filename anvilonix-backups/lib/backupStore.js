import {appendDiagnostic,publicDiagnostics} from './backupDiagnostics.js';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const stripTarget = ({ secretEnc: _secretEnc, ...safe }) => safe;
const stripSecretEnc = ({ secretEnc: _secretEnc, ...safe }) => safe;
// A run that will not finish by itself: marked needs-review, or left running/queued by an
// engine that has since restarted. A run this engine is still working on never qualifies.
export const cancellable = (run, engineStartedAt) => run?.status === 'needs-review' ||
  (['running', 'queued'].includes(run?.status) && Number.isFinite(Date.parse(run.startedAt || run.timestamp)) && Date.parse(run.startedAt || run.timestamp) < engineStartedAt);

export function createBackupStore(path) {
  let queue = Promise.resolve();
  const key = (sourceId, instance) => `${sourceId} ${instance}`;

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, schedules: {}, runs: [], targets: {} }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  const diagnosticPath=id=>{
    if(!/^[A-Za-z0-9-]{1,80}$/.test(String(id)))throw new Error('Invalid diagnostics ID');
    return `${path}.diagnostics/${id}.json`;
  };
  async function readDiagnostics(id){try{return JSON.parse(await readFile(diagnosticPath(id),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  async function persistDiagnostic(data,id,entry){
    const run=(data.runs||[]).find(r=>r.id===id);if(!run)return null;
    const d=appendDiagnostic(await readDiagnostics(id),entry);if(!d)return null;
    const dest=diagnosticPath(id);await mkdir(dirname(dest),{recursive:true});await writeFile(dest+'.tmp',JSON.stringify(d));await rename(dest+'.tmp',dest);
    const {events,samples,...summary}=publicDiagnostics(d);run.diagnostics=summary;return true;
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {}); // never poison the chain
    return run;
  }

  return {
    async reviewInterruptedRun({id,revision,requestId,username,note,digest,engineStartedAt}){return mutate(data=>{
      const fail=message=>{throw Object.assign(Error(message),{statusCode:409,expose:true});};
      const run=(data.runs||[]).find(r=>r.id===id);if(!run)fail('Backup run unavailable');
      if(run.interruptionReview?.requestId===requestId&&run.interruptionReview.username===username){if(run.interruptionReview.digest!==digest)fail('Review request ID conflict');return run;}
      if(createHash('sha256').update(JSON.stringify(run)).digest('hex')!==revision)fail('Run changed. Inspect again.');
      if(!['running','queued'].includes(run.status)||!Number.isFinite(Date.parse(run.startedAt||run.timestamp))||Date.parse(run.startedAt||run.timestamp)>=engineStartedAt)fail('Only interrupted runs from an earlier engine may be reviewed');
      if(data.backupSafety?.lease||(data.restores||[]).some(r=>r.status==='running')||(data.runs||[]).some(r=>r.id!==id&&['running','queued'].includes(r.status)&&r.sourceId===run.sourceId&&r.instance===run.instance&&Date.parse(r.startedAt||r.timestamp)>=engineStartedAt))fail('An active or uncertain operation prevents interruption review');
      run.interruptionReview={at:new Date().toISOString(),username,note,requestId,digest,previousStatus:run.status};
      run.status='needs-review';run.safetyReason='Interrupted run reviewed; historical backup outcome remains unknown. No safety lease was cleared.';
      return run;
    });},
    // Operator cancel of a run that will never finish by itself: one marked needs-review, or
    // one left running/queued by an earlier engine. The record is kept (status cancelled, with
    // who, when and why); no archive is deleted. When the export lock is held for this same
    // instance and leaseId names it, the lock is released in the same write.
    async cancelRun({id,revision,requestId,username,note,digest,engineStartedAt,leaseId=null,at=new Date().toISOString()}){return mutate(data=>{
      const fail=message=>{throw Object.assign(Error(message),{statusCode:409,expose:true});};
      const run=(data.runs||[]).find(r=>r.id===id);if(!run)fail('Backup run unavailable');
      if(run.cancellation?.requestId===requestId&&run.cancellation.username===username){if(run.cancellation.digest!==digest)fail('Cancel request ID conflict');return run;}
      if(createHash('sha256').update(JSON.stringify(run)).digest('hex')!==revision)fail('Run changed. Inspect again.');
      if(!cancellable(run,engineStartedAt))fail('Only runs that need review, or were left unfinished by an engine restart, can be cancelled');
      if((data.restores||[]).some(r=>r.status==='running'))fail('A recovery import is running; cancel after it ends');
      const lease=data.backupSafety?.lease;let lockReleased=false;
      if(leaseId){
        if(!lease||lease.id!==leaseId||lease.sourceId!==run.sourceId||lease.instance!==run.instance)fail('The backup lock changed; inspect again');
        const release={leaseId:lease.id,sourceId:lease.sourceId,instance:lease.instance,startedAt:lease.startedAt,host:lease.observation?.host||null,releasedAt:at,username,note:`Cancelled run ${run.id}: ${note}`};
        data.backupSafety={nextAllowedAt:data.backupSafety.nextAllowedAt,releases:[release,...(data.backupSafety.releases||[])].slice(0,20)};
        lockReleased=true;
      }
      run.cancellation={at,username,note,requestId,digest,previousStatus:run.status,lockReleased};
      run.status='cancelled';run.finishedAt||=at;
      run.safetyReason=`Cancelled by ${username}. The backup outcome is unknown; any archive it made is not trusted until verified.`;
      return run;
    });},
    async listS3DatabaseArchives(){return (await read()).s3DatabaseArchives||[];},
    async saveS3DatabaseArchive(entry){return mutate(data=>{data.s3DatabaseArchives||=[];const i=data.s3DatabaseArchives.findIndex(r=>r.id===entry.id);if(i>=0)data.s3DatabaseArchives[i]=entry;else{if(data.s3DatabaseArchives.length>=10000)throw Error('Database archive catalog capacity reached');data.s3DatabaseArchives.unshift(entry);}return entry;});},
    async listS3VolumeArchives(){return (await read()).s3VolumeArchives||[];},
    async saveS3VolumeArchive(entry){return mutate(data=>{data.s3VolumeArchives||=[];const i=data.s3VolumeArchives.findIndex(r=>r.id===entry.id);if(i>=0)data.s3VolumeArchives[i]=entry;else{if(data.s3VolumeArchives.length>=10000)throw Error('Volume archive catalog capacity reached');data.s3VolumeArchives.unshift(entry);}return entry;});},
    async listS3Archives(){return (await read()).s3Archives||[];},
    async removeS3Archive(id){return mutate(data=>{const before=(data.s3Archives||[]).length;data.s3Archives=(data.s3Archives||[]).filter(r=>r.id!==id);return before!==data.s3Archives.length;});},
    async saveS3Archive(entry){return mutate(data=>{data.s3Archives||=[];const index=data.s3Archives.findIndex(r=>r.id===entry.id);if(index>=0)data.s3Archives[index]=entry;else{if(data.s3Archives.length>=10000)throw Error('Remote archive catalog capacity reached');data.s3Archives.unshift(entry);}return entry;});},
    async getBackupDiagnostics(id){return readDiagnostics(id);},
    async appendBackupDiagnostic(id,entry){return mutate(data=>persistDiagnostic(data,id,entry));},
    async getBackupSafety(){return (await read()).backupSafety||{};},
    async claimBackupExport(lease){return mutate(data=>{
      data.backupSafety ||= {};
      if((data.restores||[]).some(r=>r.status==='running'))throw Object.assign(new Error('Recovery import is active; export not started'),{backupDeferred:true});
      if(data.backupSafety.lease)throw Object.assign(new Error('An earlier export needs inspection'),{backupDeferred:true});
      data.backupSafety.lease=lease;
    });},
    async finishBackupExport(id,nextAllowedAt){return mutate(data=>{
      if(data.backupSafety?.lease?.id!==id)throw new Error('Backup export ownership changed');
      data.backupSafety={nextAllowedAt,...(data.backupSafety.releases?{releases:data.backupSafety.releases}:{})};
    });},
    // Operator release of a lock left by an export whose outcome was unknown.
    // Only the named lock is released, and the release is kept for audit.
    async releaseBackupSafety({leaseId,username,note,at=new Date().toISOString()}){return mutate(data=>{
      const lease=data.backupSafety?.lease;
      if(!lease)throw Object.assign(new Error('No backup lock is held'),{statusCode:409,expose:true});
      if(lease.id!==leaseId)throw Object.assign(new Error('The backup lock changed; refresh and review it again'),{statusCode:409,expose:true});
      const release={leaseId:lease.id,sourceId:lease.sourceId,instance:lease.instance,startedAt:lease.startedAt,host:lease.observation?.host||null,releasedAt:at,username,note};
      data.backupSafety={nextAllowedAt:data.backupSafety.nextAllowedAt,releases:[release,...(data.backupSafety.releases||[])].slice(0,20)};
      return release;
    });},
    async recordRestoreReview({id,revision,requestId,username,note,observation,digest,check}) {
      return mutate(data=>{
        const job=(data.restores||[]).find(r=>r.id===id);
        const fail=message=>{throw Object.assign(new Error(message),{statusCode:409,expose:true,recoverySafe:true});};
        if(!job)fail('Recovery job no longer exists');
        const reviews=job.reviews||[];
        const prior=reviews.find(r=>r.requestId===requestId&&r.username===username);
        if(prior){if(prior.digest!==digest)fail('Review request ID conflict');return prior;}
        const current=createHash('sha256').update(JSON.stringify(job)).digest('hex');
        if(current!==revision||job.status==='running')fail('Recovery job changed. Inspect it again.');
        if(reviews.length>=20)fail('Review history capacity reached');
        const review={at:new Date().toISOString(),username,note,observation,requestId,digest,...(check?{check}:{})};
        job.reviews=[...reviews,review];return review;
      });
    },
    async listRestores() { return (await read()).restores || []; },
    async recordRestore(entry) {
      return mutate(data => {
        if(data.backupSafety?.lease)throw Object.assign(new Error('A backup export is active or needs inspection'),{statusCode:409,expose:true});
        data.restores ||= [];
        const prior=data.restores.find(r=>r.requestId===entry.requestId&&r.username===entry.username);
        if(prior){if(prior.digest!==entry.digest)throw Object.assign(new Error('Request ID conflict'),{statusCode:409,expose:true});return {job:prior,created:false};}
        if(data.restores.some(r=>r.status==='running'||(r.status==='needs-review'&&(r.destinationSourceId||r.sourceId)===(entry.destinationSourceId||entry.sourceId)&&r.restoreAs===entry.restoreAs)))throw Object.assign(new Error('A recovery is active or this destination needs review'),{statusCode:409,expose:true});
        if(data.restores.length>=5000)throw Object.assign(new Error('Recovery history capacity reached'),{statusCode:409,expose:true});
        const job={...entry,id:randomUUID(),startedAt:new Date().toISOString(),status:'running'};
        data.restores.unshift(job);return {job,created:true};
      });
    },
    async updateRestore(id,patch) { return mutate(data=>{const row=(data.restores||[]).find(r=>r.id===id);if(row)Object.assign(row,patch);return row;}); },
    async interruptRestores() { if(!(await read()).restores?.some(r=>r.status==='running'))return;return mutate(data=>{for(const r of data.restores||[])if(r.status==='running')Object.assign(r,{status:'needs-review',message:'Engine restarted. Inspect the destination before any further recovery.'});}); },
    async saveWorkspaceSchedule({sourceId, instance, repairFrom, schedule, revision, username, requestId, digest}) {
      return mutate(data => {
        data.schedules ||= {}; data.scheduleAudit ||= [];
        const prior=data.scheduleAudit.find(a=>a.requestId===requestId&&a.username===username);
        if(prior){if(prior.digest!==digest)throw Object.assign(new Error('Request ID conflict'),{statusCode:409,expose:true});return prior.result;}
        const targetKey=key(sourceId,instance),oldKey=repairFrom?key(repairFrom,instance):null;
        const target=data.schedules[targetKey]||null,old=oldKey?data.schedules[oldKey]||null:null;
        const current=createHash('sha256').update(JSON.stringify({target,old})).digest('hex');
        if(current!==revision||(repairFrom&&(!old||target)))throw Object.assign(new Error('Schedule changed. Refresh and review again.'),{statusCode:409,expose:true});
        const at=new Date().toISOString();
        if(oldKey)data.schedules[oldKey]={...old,enabled:false,nextDueAt:null,origin:'instance',updatedAt:at,replacedBy:sourceId};
        data.schedules[targetKey]={...target,...schedule,origin:'instance',updatedAt:at};
        const result={ok:true,sourceId,instance,schedule:data.schedules[targetKey],repaired:!!repairFrom};
        data.scheduleAudit.unshift({username,requestId,digest,at,sourceId,instance,repairFrom:repairFrom||null,before:target,oldBefore:old,result});
        data.scheduleAudit=data.scheduleAudit.slice(0,1000);
        return result;
      });
    },
    async getSchedule(sourceId, instance) { const d = await read(); return (d.schedules || {})[key(sourceId, instance)] || null; },
    async listScheduleAudit() { return (await read()).scheduleAudit || []; },
    async listSchedules() { const d = await read(); return d.schedules || {}; },
    async setSchedule(sourceId, instance, entry) {
      return mutate((data) => {
        data.schemaVersion = 1; data.schedules ||= {};
        const k = key(sourceId, instance);
        const merged = { ...(data.schedules[k] || {}), ...entry, updatedAt: new Date().toISOString() };
        data.schedules[k] = merged;
        return merged;
      });
    },
    async markRun(sourceId, instance, { nextDueAt, lastRunAt, deferredSince, deferralAlerted, expectedSchedule } = {}) {
      return mutate((data) => {
        const k = key(sourceId, instance);
        if (!data.schedules || !data.schedules[k]) return null;
        if (expectedSchedule !== undefined && JSON.stringify(data.schedules[k]) !== JSON.stringify(expectedSchedule)) return data.schedules[k];
        if (nextDueAt !== undefined) data.schedules[k].nextDueAt = nextDueAt;
        if (lastRunAt !== undefined) data.schedules[k].lastRunAt = lastRunAt;
        if (deferredSince !== undefined) { if (deferredSince) data.schedules[k].deferredSince = deferredSince; else delete data.schedules[k].deferredSince; }
        if (deferralAlerted !== undefined) { if (deferralAlerted) data.schedules[k].deferralAlerted = true; else delete data.schedules[k].deferralAlerted; }
        return data.schedules[k];
      });
    },
    async getWorkspaceBackupRequest(username,requestId){return (await read()).workspaceBackupRequests?.[username+' '+requestId]||null;},
    async recordWorkspaceBackup({username,requestId,digest,run}){return mutate(data=>{
      data.workspaceBackupRequests ||= {};const key=username+' '+requestId,prior=data.workspaceBackupRequests[key];
      if(prior){if(prior.digest!==digest)throw Object.assign(Error('Request ID conflict'),{statusCode:409,expose:true});return {...prior,reused:true};}
      if(Object.keys(data.workspaceBackupRequests).length>=10000)throw Object.assign(Error('Backup request audit requires maintenance'),{statusCode:409,expose:true});
      const entry={id:randomUUID(),timestamp:new Date().toISOString(),...run,username};data.runs||=[];data.runs.unshift(entry);data.runs=data.runs.slice(0,500);
      data.workspaceBackupRequests[key]={id:entry.id,digest};return entry;
    });},
    async recordRun(run) {
      return mutate((data) => {
        data.runs ||= [];
        const entry = { id: randomUUID(), timestamp: new Date().toISOString(), ...run };
        data.runs.unshift(entry);
        const removed=data.runs.slice(500);data.runs = data.runs.slice(0, 500);
        for(const old of removed)if(/^[A-Za-z0-9-]{1,80}$/.test(String(old.id)))void unlink(diagnosticPath(old.id)).catch(()=>{});
        return entry;
      });
    },
    // Patches an existing run in place, by id — for a run recorded as
    // 'running' up front (the trigger route's fire-and-poll pattern) and
    // updated to its real outcome once the backup actually finishes.
    async updateRun(id, patch) {
      return mutate(async (data) => {
        data.runs ||= [];
        const entry = data.runs.find((r) => r.id === id);
        if (!entry) return null;
        if(entry.diagnostics&&patch.finishedAt&&['success','failed','deferred','needs-review'].includes(patch.status))await persistDiagnostic(data,id,{kind:'phase',phase:patch.status,at:patch.finishedAt}).catch(()=>{});
        Object.assign(entry, patch);
        return entry;
      });
    },
    async listRuns({ limit = 100, sourceId, instance } = {}) {
      const d = await read();
      return (d.runs || []).filter((r) => (!sourceId || r.sourceId === sourceId) && (!instance || r.instance === instance)).slice(0, Math.min(Number(limit) || 100, 500));
    },
    async addTarget(record) {
      const id = randomUUID();
      return mutate((data) => { data.targets ||= {}; data.targets[id] = { id, ...record, createdAt: new Date().toISOString() }; return stripTarget(data.targets[id]); });
    },
    async listTargets() { const d = await read(); return Object.values(d.targets || {}).map(stripTarget); },
    async getTarget(id) { const d = await read(); const t = (d.targets || {})[id]; return t ? stripTarget(t) : null; },
    // Internal-only: returns secretEnc too. Never call from a route handler
    // directly — only from code building a live connection to the target.
    async getRawTarget(id) { const d = await read(); return (d.targets || {})[id] || null; },
    async updateTarget(id, patch) {
      const updated = await mutate((data) => {
        if (!data.targets || !data.targets[id]) return null;
        if(patch.config&&JSON.stringify(patch.config)!==JSON.stringify(data.targets[id].config)&&[...(data.s3Archives||[]),...(data.s3VolumeArchives||[]),...(data.s3DatabaseArchives||[])].some(r=>r.targetId===id))throw Object.assign(Error('S3 target has remote archives; create another target to change its endpoint or bucket'),{statusCode:409,expose:true});
        data.targets[id] = { ...data.targets[id], ...patch, id };
        return data.targets[id];
      });
      return updated ? stripTarget(updated) : null;
    },
    async deleteTarget(id) { return mutate((data) => { if([...(data.s3Archives||[]),...(data.s3VolumeArchives||[]),...(data.s3DatabaseArchives||[])].some(r=>r.targetId===id)||Object.values(data.schedules||{}).some(s=>s.targetId===id))throw Object.assign(Error('Target is referenced by schedules or remote archives'),{statusCode:409,expose:true}); if (data.targets) delete data.targets[id]; return true; }); },
    async getPolicy(sourceId) { const d = await read(); return (d.policies || {})[sourceId] || null; },
    async listPolicies() { const d = await read(); return d.policies || {}; },
    async setPolicy(sourceId, policy) {
      return mutate((data) => {
        data.policies ||= {};
        data.policies[sourceId] = { ...policy, updatedAt: new Date().toISOString() };
        return data.policies[sourceId];
      });
    },
    async getWebhookConfig() { const d = await read(); return d.webhook ? stripSecretEnc(d.webhook) : null; },
    // Internal-only: returns secretEnc too. Never call from a route handler
    // directly — only from code building the auth header for a real POST.
    async getRawWebhookConfig() { const d = await read(); return d.webhook || null; },
    async setWebhookConfig(config) {
      return mutate((data) => {
        if (!config) { data.webhook = null; return null; }
        data.webhook = { ...config, updatedAt: new Date().toISOString() };
        return stripSecretEnc(data.webhook);
      });
    },
  };
}
