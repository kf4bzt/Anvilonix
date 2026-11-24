import { backupActivity } from '../lib/activity.js';
import { sizeTrends } from '../lib/sizeTrend.js';
import {publicDiagnostics} from '../lib/backupDiagnostics.js';
import {publicRestore} from './workspaceRecovery.js';
import { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { asyncHandler } from '../lib/asyncHandler.js';
import {publicBackupRun} from '../lib/protectionView.js';
import { parseRemoteKey } from '../lib/remoteKey.js';

function tokensMatch(provided, expected) {
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Separately token-gated (not the admin session cookie) — meant to be polled
// machine-to-machine by Incus Control, not opened by a browser session. Mounted
// before the session-cookie middleware in server.js so it never depends on one.
export function statusRoutes({ getSourceStore, getBackupStore, storageTarget, getAnvilonixStatusToken, getBackupSafety, getHostCollectorStatus, getSchedulersPaused }) {
  const router = Router(),engineStartedAt=Date.now();

  router.use('/api/status', (req,res,next)=>{
    const token=getAnvilonixStatusToken();
    if(!token)return res.status(501).json({error:'status API disabled: ANVILONIX_STATUS_TOKEN is not set'});
    const auth=req.headers.authorization||'',provided=auth.startsWith('Bearer ')?auth.slice(7):'';
    if(!provided||!tokensMatch(provided,token))return res.status(401).json({error:'unauthorized'});
    next();
  });
  // Recent activity for the Dashboard's activity log (see lib/activity.js).
  router.get('/api/status/activity',asyncHandler(async(req,res)=>{
    const store=getBackupStore(),limit=Math.min(Math.max(Number(req.query.limit)||300,1),1000);
    const [runs,scheduleAudit,safety,restores]=await Promise.all([store.listRuns({limit:500}),store.listScheduleAudit(),store.getBackupSafety(),store.listRestores()]);
    res.set('Cache-Control','no-store').json({schemaVersion:1,events:backupActivity({runs,scheduleAudit,releases:safety.releases||[],restores,limit})});
  }));
  router.get('/api/status/host-collectors',asyncHandler(async(req,res)=>res.json(getHostCollectorStatus?await getHostCollectorStatus():{collectors:[]})));
  router.get('/api/status/backup-runs/:id/diagnostics',asyncHandler(async(req,res)=>{
    if(!/^[A-Za-z0-9-]{1,80}$/.test(req.params.id))return res.status(400).json({error:'Invalid run ID'});
    const run=(await getBackupStore().listRuns({limit:500})).find(r=>r.id===req.params.id);
    if(!run)return res.status(404).json({error:'Backup run not found'});
    res.json({run:publicBackupRun(run,{engineStartedAt}),diagnostics:publicDiagnostics(await getBackupStore().getBackupDiagnostics(run.id))});
  }));
  router.get('/api/status', asyncHandler(async (req, res) => {
    const sources = await getSourceStore().list();
    const entries = await storageTarget.listAll();
    const remoteArchives=getBackupStore().listS3Archives?await getBackupStore().listS3Archives():[];
    const remoteCompleted=remoteArchives.filter(r=>r.status==='completed');

    // Schedules, independent of resources below: a freshly-created schedule with
    // no successful run yet has no local backup on disk (so it'd never appear in
    // `resources`, which is grouped from storage) but is still real configuration
    // a caller (incus-control's confidence scoring) needs to see, distinct from
    // "no off-site backup is configured for this workload at all".
    const scheduleMap = await getBackupStore().listSchedules();
    const schedules = Object.entries(scheduleMap).map(([key, schedule]) => {
      const spaceIdx = key.indexOf(' ');
      return { sourceId: key.slice(0, spaceIdx), instance: key.slice(spaceIdx + 1), schedule };
    });

    // Grouped from storage directly, not from schedules/runs — an on-demand
    // "Back up now" resource with no schedule (and therefore no recorded run,
    // see lib/backupScheduler.js) must still be reported.
    const grouped = new Map();
    let bytesUsed = 0;
    for (const entry of entries) {
      const parsed = parseRemoteKey(entry.key);
      if (!parsed) continue;
      bytesUsed += entry.size;
      const groupKey = `${parsed.sourceId} ${parsed.instance}`;
      const list = grouped.get(groupKey) || [];
      list.push({ ...parsed, size: entry.size, mtime: entry.mtime });
      grouped.set(groupKey, list);
    }

    for(const r of remoteCompleted){const k=`${r.sourceId} ${r.instance}`,list=grouped.get(k)||[];list.push({sourceId:r.sourceId,instance:r.instance,name:r.name,size:r.bytes,mtime:r.createdAt,location:'s3',targetId:r.targetId,verifiedAt:r.verifiedAt});grouped.set(k,list);}
    const resources = await Promise.all([...grouped.values()].map(async (list) => {
      list.sort((a, b) => (a.mtime < b.mtime ? 1 : -1)); // newest first
      const { sourceId, instance } = list[0];
      const [schedule, runs] = await Promise.all([
        getBackupStore().getSchedule(sourceId, instance),
        getBackupStore().listRuns({ sourceId, instance, limit: 1 }),
      ]);
      return {
        sourceId, instance,
        latestBackup: { name: list[0].name, bytes: list[0].size, createdAt: list[0].mtime },
        backupCount: list.length, localCount:list.filter(r=>r.location!=='s3').length, remoteCount:list.filter(r=>r.location==='s3').length,
        schedule: schedule || null,
        lastRun: runs[0] || null,
      };
    }));

    res.json({
      sources,
      schedulersPaused: getSchedulersPaused ? !!getSchedulersPaused() : false,
      backupSafety: getBackupSafety ? await getBackupSafety() : null,
      capabilities: { backupDestinationSelection: true, directS3: true, customVolumeS3: true, nativePostgres: true, pairedSchedules: true, recoveryChecklist: true, recoveryAssembly: true, recoveryAttachReadOnly: true, isolatedSystemRestore: true, protectionInventory: true, recoveryAsNew: true, recoveryDestinationSelection: true, recoveryReview: true, recoveryChecks: true, backupDiagnostics: true, hostCollectors: true, backupRunCancel: true, sizeTrends: true, activity: true },
      backupDestinations: {
        local: storageTarget.location?.('') || 'Configured local storage',
        targets: (await getBackupStore().listTargets()).filter(t => ['s3', 'sftp'].includes(t.type)).map(t => ({ id: t.id, name: t.name, type: t.type })),
      },
      runs: (await getBackupStore().listRuns({limit:100})).filter(r=>!r.resourceKind).map(r=>publicBackupRun(r,{engineStartedAt})),
      // Scheduled S3 backups against their transfer limits (see lib/sizeTrend.js).
      sizeTrends: sizeTrends({ schedules: scheduleMap, runs: await getBackupStore().listRuns({ limit: 500 }) }),
      restores: (await getBackupStore().listRestores()).filter(r=>!r.resourceKind).slice(0,100).map(publicRestore),
      resources,
      schedules,
      storage: { bytesUsed, backupCount: entries.length },
    });
  }));

  router.get('/api/status/recovery-points/:sourceId/:instance',asyncHandler(async(req,res)=>{
    const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
    const {sourceId,instance}=req.params;
    if(!valid(sourceId)||!valid(instance))return res.status(400).json({error:'Invalid backup resource'});
    const source=await getSourceStore().get(sourceId);
    const offset=Number(req.query.offset||0),limit=Number(req.query.limit||25);
    if(!Number.isInteger(offset)||offset<0||offset>100000||!Number.isInteger(limit)||limit<1||limit>100)return res.status(400).json({error:'Invalid page'});
    const prefix=`${sourceId}/${instance}/`;
    const keys=(await storageTarget.list(prefix)).filter(key=>{const p=parseRemoteKey(key);return p?.sourceId===sourceId&&p.instance===instance&&key.endsWith('.tar.gz');}).sort().reverse();
    const remote=getBackupStore?.().listS3Archives?(await getBackupStore().listS3Archives()).filter(r=>r.status==='completed'&&r.sourceId===sourceId&&r.instance===instance):[];
    if(!source&&!keys.length&&!remote.length)return res.status(404).json({error:'No stored backup resource'});
    const all=[...keys.map(key=>({key,name:parseRemoteKey(key).name,location:'local'})),...remote.map(r=>({name:r.name,bytes:r.bytes,createdAt:r.createdAt,location:'s3',targetId:r.targetId,verifiedAt:r.verifiedAt,restoreVerification:'not-reported'}))].sort((a,b)=>b.name.localeCompare(a.name));
    const points=await Promise.all(all.slice(offset,offset+limit).map(async p=>{if(p.location==='s3')return p;const info=await storageTarget.stat(p.key);return {name:p.name,bytes:info.size,createdAt:info.mtime,location:'local',restoreVerification:'not-reported'};}));
    res.json({sourceId,instance,points,total:all.length,offset,limit,nextOffset:offset+limit<all.length?offset+limit:null});
  }));
  return router;
}
