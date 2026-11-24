import {maintenanceMemory} from '../../test/fixtures/maintenance-runs.js';
import {declarationMemory} from '../../test/fixtures/declarations.js';
import {topologyFixture} from '../../test/fixtures/topology.js';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../app.js';

const pushHash=(endpoint)=>createHash('sha256').update(endpoint).digest('hex').slice(0,32);
export async function startLogDashboard({ stopped = false, snapshotPolicy = false, snapshotExpiry = false, imageCleanup = false, resources = false, insights = false, releases = false, diagnostics = false, topology = false, declarations = false, maintenanceRuns = false, failure = false, drills = false, forwards = false, loadBalancers = false, assistant = false, gitops = false, hosts = false, fresh = false, golden = false, live = false, display = false, alerts = false, history = false, twoFactor = false, deployIssue = false, ops = false, push = false, activity = false } = {}) {
  const alertState={webhook:null},alertWrites=[];
  const tfa={enabled:twoFactor==='on',recoveryUsed:false,calls:[]};
  // ops: Control keeps API tokens and maintenance windows in memory.
  const opsState={tokens:[],windows:[],notes:[]};
  // push: Control's push devices for alice (a stand-in public key; the browser side is stubbed).
  const pushState={publicKey:Buffer.concat([Buffer.from([4]),Buffer.alloc(64,7)]).toString('base64url'),devices:push==='other'?[{id:'aaaaaaaaaaaaaaaa',label:'Work laptop',minSeverity:'critical',createdAt:'2026-11-20T10:00:00Z',lastSentAt:null,lastError:{at:'2026-11-21T10:00:00Z',message:'Push service answered HTTP 500'},endpointHash:'f'.repeat(32),service:'fcm.googleapis.com'}]:[],saved:[],tests:[]};
  // history: a Monitoring with one node and the 'web' workload, and generated history
  // (a gap 90–60 minutes ago) for any series it is asked for.
  const historyCalls=[];
  const monitoringFake={request:async path=>{
    const now=Date.now(),iso=new Date(now).toISOString();
    if(path==='/api/snapshot')return {pollSeconds:15,lastSuccess:iso,snapshot:{generatedAt:iso,servers:[{id:'lab',name:'Synthetic lab',errors:[]}],
      nodes:[{id:'node-a',name:'member-a',serverId:'lab',serverName:'Synthetic lab',status:'Online',cpuTotal:8,cpuPercent:22,memoryUsed:6*1024**3,memoryTotal:16*1024**3,hostCollector:'connected',filesystems:[]}],
      workloads:[{id:'["lab","default","web"]',name:'web',project:'default',node:'member-a',nodeId:'node-a',kind:'container',status:'Running',cpuCoresUsed:0.4,cpuPercent:20,cpuAllocated:2,memoryUsed:700*1048576,memoryAllocated:2*1024**3}],
      storage:[{id:'pool-a',name:'default',serverName:'Synthetic lab',node:'member-a',nodeId:'node-a',driver:'zfs',status:'Created',used:40*1024**3,total:100*1024**3,volumes:[]}]}};
    if(path==='/api/services/status')return {generatedAt:iso,services:[
        {name:'RustFS',url:'http://10.0.0.5:9000/health',state:'up',checkedAt:iso,latencyMs:38,error:null,downSince:null,uptime:{'24h':99.31,'7d':99.9,'30d':99.97},avgLatencyMs24h:41,maintenance:{until:new Date(now+3600000).toISOString(),reason:'Disk swap in rack 2'}},
        {name:'Gitea',url:'https://git.lab.invalid/api/healthz',state:'down',checkedAt:iso,latencyMs:null,error:'HTTP 502',downSince:new Date(now-12*60000).toISOString(),uptime:{'24h':97.2,'7d':99.6,'30d':99.88},avgLatencyMs24h:120}],
      maintenance:[{scope:{kind:'service',name:'RustFS'},reason:'Disk swap in rack 2',startsAt:new Date(now-60000).toISOString(),endsAt:new Date(now+3600000).toISOString()}],
      incidents:[{name:'Gitea',start:new Date(now-12*60000).toISOString(),end:null,error:'HTTP 502'},{name:'RustFS',start:new Date(now-3*86400000).toISOString(),end:new Date(now-3*86400000+25*60000).toISOString(),error:'Timed out after 10s'}],
      certificates:[{name:'Gitea',host:'git.lab.invalid',port:443,source:'service',checkedAt:iso,validTo:new Date(now+9.5*86400000).toISOString(),daysLeft:9.5,level:'warning',issuer:"Let's Encrypt",trusted:true,nameMatches:true,error:null,alerting:'warning'},
        {name:'NAS',host:'nas.lab.invalid',port:8443,source:'extra',checkedAt:iso,validTo:new Date(now+300*86400000).toISOString(),daysLeft:300,level:'ok',issuer:'nas.lab.invalid',trusted:false,nameMatches:true,error:null,alerting:null}]};
    if(path==='/api/insights'){const web={id:'["lab","default","web"]',name:'web',project:'default',node:'member-a',serverId:'lab',serverName:'Synthetic lab'};
      return {generatedAt:iso,rulesSource:'control',
        forecasts:[{kind:'pool',id:'pool-a',name:'default',node:'member-a',serverName:'Synthetic lab',current:80,perDay:3,daysToFull:6.7,enoughHistory:true},{kind:'disk',...web,current:45,perDay:0.2,daysToFull:null,enoughHistory:true}],
        rightsizing:[{...web,resource:'memory',direction:'down',current:'8GiB',suggested:'1536MiB',peak:960,unit:'MiB',days:30,reason:'Peak memory in 30 days was 12% of the limit.'}],
        active:[{key:'cpu:["lab","default","web"]',rule:'instance-cpu-sustained',severity:'warning',title:'web: CPU above 90% of its limit for 15 minutes',message:'Averaging 96% of its 2-CPU limit since earlier.',since:iso,ref:web}]};}
    if(path.startsWith('/api/history?')){
      const q=new URL(path,'http://x').searchParams,range=q.get('range'),keys=q.getAll('series');historyCalls.push({range,keys});
      const step=range==='1h'||range==='24h'?60000:900000,span={'1h':3600000,'24h':86400000,'7d':7*86400000,'30d':30*86400000}[range];
      const series={};
      for(const key of keys){const metric=key.split(':').pop(),unit=metric==='up'?'ratio':metric==='latency'?'ms':metric==='cpu'&&key.startsWith('workload:')?'cores':metric==='memory'&&key.startsWith('workload:')?'MiB':'percent';
        const scale=unit==='cores'?0.5:unit==='MiB'?800:unit==='ms'?80:50,points=[];
        for(let t=now-Math.min(span,3*3600000);t<=now;t+=step){const ago=now-t;if(ago>60*60000&&ago<90*60000)continue;const start=t-t%step,v=unit==='ratio'?(Math.sin(t/900000)>0.97?0.8:1):scale*(0.5+0.4*Math.sin(t/600000));points.push([start,Number(v.toFixed(3)),Number((unit==='ratio'?1:v*1.3).toFixed(3))]);}
        series[key]={unit,step,points};}
      return {range,generatedAt:iso,series};
    }
    throw Object.assign(new Error('Not found'),{status:404});
  }};
    const runMemory=maintenanceMemory();
    const serviceMemory=declarationMemory();
    const releasePalette=createHash('sha256').update(readFileSync(new URL('../../public/anvilonix-palette.css',import.meta.url))).digest('hex');
    const dataDir = await mkdtemp(join(tmpdir(), 'dashboard-live-logs-'));
    const counts = { opened: 0, closed: 0, follow: 0, input: 0 }, calls = [], expiryWrites = [], imageWrites = [], recommendationWrites = [], recommendationStates = {};
    let releaseInsights, releaseRead, releaseFollow, delayRead = false, delayFollow = false;
    const upstream = http.createServer(), peers = new WebSocketServer({ server: upstream });
    peers.on('connection', socket => {
        counts.opened++; socket.send(Buffer.from('live connection started\n'));
        socket.on('message', () => counts.input++); socket.on('close', () => counts.closed++);
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const instance = { name: 'web', status: stopped ? 'Stopped' : 'Running', type: 'container', host: 'member-a', location:'member-a', config: { 'volatile.uuid': 'synthetic-web' },
        // live: what Control reports for a running instance (address, usage, start time).
        ...(live ? { ipv4: '10.0.234.73', memory: 734003200, diskUsed: 3221225472, diskTotal: 10737418240, startedAt: new Date(Date.now() - 5 * 3600000).toISOString() } : {}) };
    if(diagnostics==='replaced')instance.config['volatile.uuid']='replacement';
    const diagnosticTime=Date.now();
    // Restore drills: one passed and one degraded record, plus a leftover labelled copy.
    let leftover=drills?{name:'drill-web-abcdef',status:'Stopped',config:{'volatile.uuid':'drill-copy-uuid','user.anvilonix.drill':'drill-0123456789abcdef'}}:null;
    if(drills){
        const base={serverId:'lab',sourceId:'src',instance:'web',archiveTargetId:'s3',pool:'default',target:null,username:'alice',expectedPorts:[80],bootDeadlineSeconds:300,step:'done'};
        await writeFile(join(dataDir,'drills.json'),JSON.stringify([
            {...base,id:'d1',drillId:'drill-1111111111111111',backupName:'web-2026-11-16',restoreAs:'drill-web-111111',startedAt:'2026-11-16T02:00:00Z',finishedAt:'2026-11-16T02:04:12Z',status:'completed',outcome:'passed',cleanup:'deleted',timings:{importSeconds:180,bootSeconds:52,checksSeconds:20,recoverySeconds:252},checks:{agent:'available',init:'running',failedUnits:[],listeningPorts:[22,80],expectedPorts:[80],missingPorts:[]},message:'Booted, systemd running and port(s) 80 listening. The drill copy was deleted.'},
            {...base,id:'d2',drillId:'drill-0123456789abcdef',backupName:'web-2026-11-17-'+'long-name-'.repeat(4),restoreAs:'drill-web-abcdef',startedAt:'2026-11-17T02:00:00Z',finishedAt:'2026-11-17T02:05:00Z',status:'needs-attention',outcome:'degraded',cleanup:'failed',timings:{importSeconds:200,bootSeconds:60,checksSeconds:40,recoverySeconds:260},checks:{agent:'available',init:'degraded',failedUnits:['nginx.service'],listeningPorts:[22],expectedPorts:[80],missingPorts:[80]},message:'systemd reported degraded (failed: nginx.service); expected port(s) 80 were not listening. Cleanup did not complete (no confirmed reply).'},
        ]));
    }
    // Network forwards on incusbr0: one existing rule; POST appends a new forward.
    const forwardRows=forwards?[{listenAddress:'192.168.1.50',description:'',defaultTarget:'',location:'member-with-a-long-infrastructure-hostname',ports:[{protocol:'tcp',listenPort:'8080',targetAddress:'10.0.0.5',targetPort:'80',description:'Synthetic web forward with a long description for layout'}]}]:[];
    // HAProxy load balancers: one existing balancer with mixed backend health.
    const lbFrontend={name:'web',mode:'http',listenPort:80,balance:'roundrobin',healthCheck:{type:'http',path:'/healthz',intervalSeconds:5},backends:[{address:'10.0.0.11',port:8080,weight:100},{address:'10.0.0.12',port:8080,weight:100}]};
    const lbRows=loadBalancers?[{name:'edge-lb',network:'incusbr0',ipv4:null,legacy:false,frontends:[lbFrontend],revision:'a'.repeat(64),instanceUuid:'uuid-edge',instanceStatus:'Running',address:'10.0.0.20'}]:[];
    if(diagnostics){
        const records=Array.from({length:30},(_,n)=>({id:n===0?'snapshot-diagnostic':n===1?'legacy-diagnostic':'history-'+n,kind:n<2?'create-snapshot':'start',serverId:'lab',instanceName:'web',username:'alice',status:n<2?'needs-attention':'succeeded',message:n<2?'Completion could not be confirmed.':'Power action completed',deployedAt:new Date(diagnosticTime-3000-n*1000).toISOString(),startedAt:new Date(diagnosticTime-2000-n*1000).toISOString(),finishedAt:new Date(diagnosticTime-1000-n*1000).toISOString(),connection:{apiUrl:'https://control.invalid:8443',fingerprint:diagnostics==='connection-changed'?'c'.repeat(64):'a'.repeat(64)},...(n===0?{intent:{snapshotName:'manual-check',expectedUuid:'synthetic-web'},failure:{category:'not-found',httpStatus:404}}:{}),digest:'private-request-digest',requestId:'private-request-id'}));
        await writeFile(join(dataDir,'operations.json'),JSON.stringify(records));
    }

    const gitopsRepo=gitopsMemory(),hostsRunner=hostsMemory();
    // fresh: a new install with no Incus connection until one is registered.
    let registered=null;
    // golden: publishing an image from the web instance.
    const published=[],publishCalls=[];
    // Jarvis: a streamed reply that ends with one pending proposal.
    const assistantCalls=[];
    const control = {
        stream: async (path, options) => {
            assistantCalls.push({path,body:JSON.parse(options.body)});
            const frames=[{type:'token',text:'Checking '},{type:'token',text:'<b>web</b>'},{type:'done',reply:'**web** is stopped. <img src=x onerror=alert(1)>',pendingAction:{id:'proposal-0123456789abcdef',description:'Start instance web',rollback:'Stop it again from Infrastructure.'}}];
            return new Response(new ReadableStream({start(c){const e=new TextEncoder();for(const f of frames)c.enqueue(e.encode(`data: ${JSON.stringify(f)}\n\n`));c.close();}}),{status:200,headers:{'content-type':'text/event-stream'}});
        },
        // display: the wall display account signs in as a viewer.
        // twoFactor: alice needs a code (123456) or the recovery code ABCDE-FGHIJ (usable once).
        login: async (username, _password, second = {}) => {
            if (display && username === 'wall') return { username: 'wall', role: 'viewer' };
            if (twoFactor && tfa.enabled) {
                if (!second.code && !second.recoveryCode) throw Object.assign(new Error('Upstream HTTP 401'), { status: 401, upstreamMessage: 'two-factor code required' });
                if (second.recoveryCode && second.recoveryCode.toUpperCase() === 'ABCDE-FGHIJ' && !tfa.recoveryUsed) { tfa.recoveryUsed = true; return { username: 'alice', role: 'admin', recoveryCodesLeft: 2 }; }
                if (second.code !== '123456') throw Object.assign(new Error('Upstream HTTP 401'), { status: 401, upstreamMessage: 'invalid two-factor code' });
            }
            return { username: 'alice', role: 'admin' };
        },
        async request(path, options = {}) {
            calls.push({ path, method: options.method || 'GET' });
            // activity: Control's audit trail and alert history for the Activity page.
            if(activity&&path.startsWith('/api/operations/audit'))return [{timestamp:'2026-11-24T21:05:00Z',username:'alice',action:'alerts.config.update',outcome:'success',status:200},{timestamp:'2026-11-24T20:30:00Z',username:'token:Weekly report',action:'notification.send',outcome:'success',status:200},{timestamp:'2026-11-23T09:00:00Z',username:'mallory',action:'auth.login',outcome:'failure',status:401}];
            if(activity&&path==='/api/alerts')return {active:[],history:[{at:'2026-11-24T19:00:00Z',state:'firing',severity:'critical',title:'Service down: Gitea',message:'HTTP 502',source:'monitoring'}]};
            if(!push&&path.startsWith('/api/push'))throw Object.assign(new Error('Upstream HTTP 404'),{status:404});
            if(push&&path.startsWith('/api/push')){
              if(path==='/api/push')return {publicKey:pushState.publicKey,devices:pushState.devices};
              if(path==='/api/push/devices'&&options.method==='POST'){const b=JSON.parse(options.body);pushState.saved.push(b);const hash=pushHash(b.endpoint);const found=pushState.devices.find(d=>d.endpointHash===hash);if(found){Object.assign(found,{label:b.label,minSeverity:b.minSeverity});return found;}const d={id:String(pushState.devices.length+1).padStart(16,'b'),label:b.label,minSeverity:b.minSeverity,createdAt:new Date().toISOString(),lastSentAt:null,lastError:null,endpointHash:hash,service:new URL(b.endpoint).hostname};pushState.devices.push(d);return d;}
              if(path.endsWith('/test')){pushState.tests.push(path);return {sent:true};}
              if(options.method==='DELETE'){pushState.devices=pushState.devices.filter(d=>!path.endsWith(d.id));return {ok:true};}
            }
            if(ops&&path==='/api/notifications'){opsState.notes.push(JSON.parse(options.body));return {delivered:true};}
            if(ops&&path.startsWith('/api/tokens')){const b=options.body?JSON.parse(options.body):{};
              if(options.method==='POST'){const id=String(opsState.tokens.length+1).padStart(12,'0');const t={id,name:b.name,role:b.role,prefix:`anx_${id}`,createdAt:new Date().toISOString(),createdBy:'alice',expiresAt:b.expiresInDays?new Date(Date.now()+b.expiresInDays*86400000).toISOString():null,lastUsedAt:null};opsState.tokens.push(t);return {...t,token:`anx_${id}_${'k'.repeat(43)}`};}
              if(options.method==='DELETE'){opsState.tokens=opsState.tokens.filter(t=>!path.endsWith(t.id));return {ok:true};}
              return opsState.tokens;}
            if(ops&&path.startsWith('/api/maintenance')){const b=options.body?JSON.parse(options.body):{},now=Date.now();
              if(path==='/api/maintenance'&&options.method==='POST'){const start=b.startsAt?Date.parse(b.startsAt):now;const w={id:`w${opsState.windows.length+1}`,scope:b.scope,reason:b.reason||'',startsAt:new Date(start).toISOString(),endsAt:b.endsAt||new Date(start+b.durationMinutes*60000).toISOString(),createdBy:'alice'};opsState.windows.push(w);return w;}
              if(path.endsWith('/end')){const w=opsState.windows.find(x=>path.includes(`/${x.id}/`));if(Date.parse(w.startsAt)>now){opsState.windows=opsState.windows.filter(x=>x!==w);return {...w,state:'deleted'};}w.endedAt=new Date(now).toISOString();w.endedBy='alice';return {...w,state:'ended'};}
              return opsState.windows.map(w=>({...w,state:w.endedAt||Date.parse(w.endsAt)<=now?'ended':Date.parse(w.startsAt)>now?'upcoming':'active'}));}
            if(twoFactor&&path.startsWith('/api/me/2fa')){
              const body=options.body?JSON.parse(options.body):{};tfa.calls.push({path,body});
              if(path==='/api/me/2fa')return {available:true,enabled:tfa.enabled,enabledAt:tfa.enabled?'2026-11-20T10:00:00Z':null,recoveryCodesLeft:tfa.enabled?10:null};
              if(path==='/api/me/2fa/setup'){if(body.currentPassword!=='pw')throw Object.assign(new Error('x'),{status:400,upstreamMessage:'current password incorrect'});return {secret:'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',uri:'otpauth://totp/Anvilonix%3Aalice?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Anvilonix&algorithm=SHA1&digits=6&period=30'};}
              if(path==='/api/me/2fa/enable'){if(body.code!=='123456')throw Object.assign(new Error('x'),{status:400,upstreamMessage:'that code does not match; check the time on your phone and try the next code'});tfa.enabled=true;return {ok:true,recoveryCodes:Array.from({length:10},(_,i)=>`AAAA${'BCDEFGHIJK'[i]}-BBBBB`)};}
              if(path==='/api/me/2fa/disable'){tfa.enabled=false;return {ok:true};}
            }
            // alerts: Control's alert config, with webhook writes and test sends recorded.
            if(alerts&&path==='/api/alert-config'){if(options.method==='PUT'){const b=JSON.parse(options.body);if(b.webhook!==undefined)alertState.webhook=b.webhook&&{url:b.webhook.url,flavor:b.webhook.flavor,authHeader:b.webhook.authHeader,minSeverity:b.webhook.minSeverity};alertWrites.push(b);return {ok:true};}return {config:{rules:{serverUnreachable:{enabled:true},storagePressure:{enabled:true,thresholdPct:85},memberDown:{enabled:true},memberMemoryPressure:{enabled:true,thresholdPct:85},memberStoragePressure:{enabled:true,thresholdPct:85},instanceDown:{enabled:true},instanceDiskPressure:{enabled:true,thresholdPct:85},backupFailed:{enabled:true},incusOutdated:{enabled:true},incusVersionMismatch:{enabled:true},gitopsStaleDrift:{enabled:true,thresholdHours:24},instanceCpuSustained:{enabled:true,thresholdPct:90,thresholdMinutes:15},instanceMemorySustained:{enabled:true,thresholdPct:95,thresholdMinutes:10},capacityForecast:{enabled:true,thresholdDays:14},certificateExpiry:{enabled:true,thresholdDays:14}},webhook:alertState.webhook,digest:{enabled:false,intervalHours:24}},digestState:null};}
            if(alerts&&path==='/api/alert-config/test'){alertWrites.push('test');return {ok:true};}
            if(maintenanceRuns&&path.includes('/topology/maintenance-runs'))return runMemory.request(path,options);
            if(declarations&&path.includes('/topology/services')){if(declarations==='legacy')throw Object.assign(Error('missing'),{status:404});const result=await serviceMemory.request(path,options);if(declarations==='uncertain'&&options.method)throw Error('Synthetic lost response');return result;}
            if(failure&&path.includes('/topology/failure-simulation')){const member=new URL(path,'http://x').searchParams.get('member');if(failure==='error')throw Object.assign(Error('down'),{status:500});return failureFixture(member,new URL(path,'http://x').searchParams.get('reservePercent'));}
            if(failure&&path.endsWith('/topology/failure-readiness'))return {schemaVersion:1,readOnly:true,generatedAt:new Date().toISOString(),snapshotAt:new Date().toISOString(),standalone:true,complete:true,reservePercent:10,worst:'host-a',members:[{member:'host-a',quorum:'not-applicable',complete:true,summary:failureFixture('host-a','10').summary}]};
            if(topology && path.endsWith('/topology/alert-context')){if(topology==='unavailable')throw Error('unavailable');return {status:'available',evaluatedAt:new Date().toISOString(),completedAt:new Date().toISOString(),items:[{key:'down-web',rule:'instance-down',subject:'web',severity:'warning',title:'Workload signal'}]};}
            if(topology && path.endsWith('/topology')){const s=topologyFixture();if(declarations)s.services=serviceMemory.rows();if(topology==='cluster'){s.clusterEnabled=true;s.instances[0].location='member-a';s.members=[{name:'member-a',status:'Online'},{name:'member-b',status:'Online'}];s.sources.members={status:'available',checkedAt:new Date().toISOString()};}return s;}
            if(topology==='cluster'&&path.endsWith('/cluster'))return {enabled:true,members:[{name:'member-a',status:'Online',roles:[]},{name:'member-b',status:'Online',roles:[]}]};
            if(topology==='cluster'&&options.method==='POST'&&(/\/move$/.test(path)||/\/(evacuate|restore)$/.test(path)))return {ok:true};
            if(drills&&path==='/api/servers/lab/instances')return [instance,...(leftover?[{name:leftover.name,status:leftover.status}]:[])];
            if(drills&&leftover&&path===`/api/servers/lab/instances/${leftover.name}`){if(options.method==='DELETE'){leftover=null;return {};}return leftover;}
            if(hosts&&path==='/api/servers/lab/cluster')return {enabled:true,members:[{name:'member-a',status:'Online'},{name:'member-b',status:'Online'}]};
            if(hosts&&path.startsWith('/api/servers/lab/topology/failure-simulation')){const m=new URL(path,'http://x').searchParams.get('member');return {summary:{displaced:m==='member-a'?2:0,noCapacity:0},workloads:m==='member-a'?[{name:'web',running:true,outcome:'relocatable'},{name:'gitlab',running:true,outcome:'needs-restore'}]:[]};}
            if(hosts&&path==='/api/servers/lab/ceph/health')return {configured:false};
            if(gitops&&(path.startsWith('/api/gitops/')||path.startsWith('/api/operations/audit?')))return gitopsRepo.request(path,options);
            if(assistant&&path==='/api/assistant/status')return {enabled:true};
            if(assistant&&path.startsWith('/api/assistant/actions/')){assistantCalls.push({path,body:JSON.parse(options.body||'{}')});return {ok:true,message:'Instance web started.'};}
            if (path === '/api/me') return { username: 'alice', role: 'admin' };
            if(fresh&&path==='/api/client-certificate')return {pem:'-----BEGIN CERTIFICATE-----\nMIIBsynthetic\n-----END CERTIFICATE-----\n',fingerprint:'c'.repeat(64),subject:'CN=anvilonix-control',validTo:'2036-11-17T00:00:00.000Z'};
            if(fresh&&path==='/api/servers'&&options.method==='POST'){registered=JSON.parse(options.body);return {id:'lab',...registered};}
            if(fresh&&path==='/api/servers'&&!registered)return [];
            if(fresh&&path==='/api/servers/lab/connection-diagnostics')return {schemaVersion:1,startedAt:'2026-11-18T00:00:00Z',completedAt:'2026-11-18T00:00:01Z',stages:[{id:'incus-api',label:'Dashboard → Incus API',status:'passed',summary:'The Incus API responded.'}]};
            if (path === '/api/servers') return [{ id: 'lab', name: 'Synthetic lab', apiUrl: 'https://control.invalid:8443', fingerprint: 'a'.repeat(64) },...(insights==='switch'||insights==='delayed'||topology==='switch'?[{id:'other',name:'Other lab',apiUrl:'https://other.invalid:8443',fingerprint:'b'.repeat(64)}]:[])];
            if (path === '/api/servers/lab/instances') return [instance];
            if (path === '/api/servers/lab/instances/web') {
                if (delayFollow) await new Promise(resolve => { releaseFollow = resolve; });
                return instance;
            }
            if((snapshotPolicy||snapshotExpiry) && path.endsWith('/checkpoints/options'))return {instance:{name:'web',status:'Running'},snapshots:snapshotExpiry?[{name:'snap0',createdAt:'2029-01-01T00:00:00Z',expiresAt:'2030-02-01T00:00:00Z',stateful:false}]:[],pool:{name:'default',driver:'btrfs'},blockers:['Synthetic checkpoint creation disabled'],warnings:[],excludedDisks:[]};
            if(snapshotPolicy && path.endsWith('/snapshot-policy/options'))return {local:{schedule:'',expiry:''},effective:{schedule:'@weekly',expiry:'4w'},stopped:'false',pattern:'snap%d',manualExpiry:null,warnings:['Expiry policy applies to future snapshots; retained snapshot expiry dates are unchanged.']};
            if(snapshotPolicy && path.endsWith('/snapshot-policy/preview')){const after=JSON.parse(options.body);return {instance:{name:'web',uuid:'synthetic-web'},revision:'synthetic-review',after,changes:Object.entries(after).map(([field,after])=>({field,before:'',after})),warnings:['Retained snapshot expiry dates are unchanged.']};}
            if(snapshotPolicy && path.endsWith('/snapshot-policy') && options.method==='POST')return {ok:true};
            if(snapshotExpiry && path.endsWith('/snapshot-expiry/options'))return {instance:{name:'web',uuid:'synthetic-web'},snapshotName:'snap0',snapshot:{name:'snap0',createdAt:'2029-01-01T00:00:00Z',expiresAt:'2030-02-01T00:00:00Z'},warnings:[]};
            if(snapshotExpiry && path.endsWith('/snapshot-expiry/preview')){const intent=JSON.parse(options.body);return {instance:{name:'web',uuid:'synthetic-web'},snapshotName:'snap0',snapshot:{name:'snap0',expiresAt:'2030-02-01T00:00:00Z'},revision:'synthetic-expiry',expiresAt:intent.expiresAt,shortensRetention:intent.expiresAt!==null&&Date.parse(intent.expiresAt)<Date.parse('2030-02-01T00:00:00Z'),warnings:['Only this snapshot expiry changes.']};}
            if(snapshotExpiry && path.endsWith('/snapshot-expiry') && options.method==='POST'){expiryWrites.push(JSON.parse(options.body));return {ok:true};}
            if(golden&&path==='/api/servers/lab/instances/web/publish-image/preview'){const alias=JSON.parse(options.body).alias;return {instance:{name:'web',uuid:'synthetic-web-uuid',type:'container',status:'Running',location:'member-a',os:'Debian',release:'bookworm'},alias,aliasTaken:alias==='taken-image',rootSize:'20GiB',windows:false,settings:{type:'container',profiles:['default'],cpu:2,memory:'2GiB',network:'incusbr0',ports:[]}};}
            if(golden&&path==='/api/servers/lab/instances/web/publish-image'){const b=JSON.parse(options.body);publishCalls.push(b);published.push({alias:b.alias,fingerprint:'e'.repeat(64),type:'container',description:b.description,source:'web',sourceUuid:b.uuid,publishedBy:'alice',prepared:b.prepare,size:2*1024**3,uploadedAt:'2026-11-19T10:00:00Z'});return {alias:b.alias,fingerprint:'e'.repeat(64),prepared:b.prepare,report:['Took snapshot anvilonix-publish-1 of web.','Cleared the machine ID; each copy creates its own on first boot.'],leftovers:[]};}
            if(golden&&path==='/api/servers/lab/images/published')return published;
            if(golden&&path===`/api/servers/lab/images/${'e'.repeat(64)}`&&options.method==='DELETE'){published.length=0;return {ok:true};}
            if(golden&&path.endsWith('/image-cleanup/options'))return {revision:'r',images:[],candidates:[],estimatedBytes:0,blockers:[],warnings:[]};
            if(imageCleanup && (path.endsWith('/image-cleanup/options')||path.endsWith('/image-cleanup/preview'))){
                const eligible={fingerprint:'a'.repeat(64),alias:'cached-linux',description:'Cached Linux',type:'container',size:1024**3,cached:true,eligible:true,reasons:[]};
                const protectedImage={...eligible,fingerprint:'b'.repeat(64),alias:'keep-me',description:'Aliased Linux',eligible:false,reasons:['Has aliases']};
                const candidates=imageCleanup==='empty'?[]:[eligible];
                return {revision:'image-review',images:imageCleanup==='empty'?[protectedImage]:[eligible,protectedImage],candidates,estimatedBytes:candidates.length*1024**3,blockers:imageCleanup==='busy'?['Wait for active Incus operations to finish before reviewing image cleanup.']:[],warnings:['Deletion does not remove instances or snapshots. Image sizes do not guarantee reclaimed space.']};
            }
            if(imageCleanup && path.endsWith('/image-cleanup')&&options.method==='POST'){imageWrites.push(JSON.parse(options.body));return {removed:1,estimatedBytes:1024**3};}
            if(resources && path.endsWith('/resources'))return {networks:Array.from({length:35},(_,n)=>({name:'incusbr'+n,type:'bridge',managed:true})),pools:[{name:'default',driver:'btrfs',status:'Created',used:1024**3,total:100*1024**3}],profiles:[{name:'default',description:'Shared default profile',usedBy:1}]};
            if(resources && path.endsWith('/cluster'))return {enabled:true,members:[{name:'member-with-a-long-infrastructure-hostname',status:'Online',roles:['database','database-leader'],cpuThreads:32,memoryTotal:128*1024**3,incusVersion:'6.20-long-version-for-layout-check'}]};
            if(loadBalancers&&path==='/api/servers/lab/loadbalancers'&&!options.method)return lbRows;
            if(loadBalancers&&path==='/api/servers/lab/loadbalancers/render')return {revision:'b'.repeat(64),config:'# anvilonix-revision '+'b'.repeat(64)+'\nfrontend fe_web\n  bind :80\nbackend be_web\n  server s1 10.0.0.11:8080 weight 100 check inter 5s'};
            if(loadBalancers&&path==='/api/servers/lab/loadbalancers'&&options.method==='POST'){const b=JSON.parse(options.body);lbRows.push({...b,legacy:false,revision:'b'.repeat(64),instanceUuid:'uuid-'+b.name,instanceStatus:'Running',address:null});return lbRows.at(-1);}
            if(loadBalancers&&/^\/api\/servers\/lab\/loadbalancers\/[^/]+\/status$/.test(path))return {name:path.split('/')[5],state:'ready',cloudInit:'done',liveRevision:'a'.repeat(64),expectedRevision:'a'.repeat(64),checkedAt:new Date().toISOString(),health:[{frontend:'web',backends:[{address:'10.0.0.11',port:8080,status:'UP',check:'L7OK'},{address:'10.0.0.12',port:8080,status:'DOWN',check:'L4CON'}]}]};
            if(loadBalancers&&/^\/api\/servers\/lab\/loadbalancers\/[^/]+$/.test(path)){const lb=lbRows.find(l=>l.name===path.split('/')[5]);return {...lb,config:'# anvilonix-revision '+lb.revision};}
            if(forwards&&path==='/api/servers/lab/networks/incusbr0/forwards'&&!options.method)return forwardRows;
            if(forwards&&path==='/api/servers/lab/networks/incusbr0/forwards'&&options.method==='POST'){const b=JSON.parse(options.body);forwardRows.push({listenAddress:b.listenAddress,description:'',defaultTarget:'',location:b.target||null,ports:[{protocol:b.protocol,listenPort:String(b.listenPort),targetAddress:b.targetAddress,targetPort:String(b.targetPort),description:b.description||''}]});return {ok:true,created:true};}
            if(resources && /\/networks\/incusbr[0-9]+$/.test(path))return {name:path.split('/').pop(),type:'bridge',managed:true,status:'Created',config:{'ipv4.address':'10.0.0.1/24'},used_by:[]};
            if(resources && path.endsWith('/profiles/default'))return {name:'default',description:'Shared default profile',config:{'limits.cpu':'2'},devices:{root:{type:'disk',pool:'default',path:'/'}},used_by:[]};
            if(insights && path.endsWith('/confidence')){
                if(insights==='unavailable'||insights==='partial')throw Error('Synthetic confidence unavailable');
                if(insights==='delayed'&&path.includes('/lab/'))await new Promise(resolve=>{releaseInsights=resolve;});
                const empty=insights==='empty',other=path.includes('/other/'),keys=['state','recovery','offsiteBackup','host','storage','network','resources','maintenance'];
                return {infrastructure:{score:empty?0:other?95:80,label:other?'Excellent':'Good',workloadCount:empty?0:1,categories:Object.fromEntries(keys.map(k=>[k,80])),recommendations:empty?[]:[{id:'web:recovery',workload:'web',category:'Recovery',signal:'recovery',title:'Create a recovery point',text:'Enable scheduled snapshots on web',reason:'No recent recovery point',priority:'high',estimatedMinutes:2,potentialGain:5}],evaluatedAt:'2026-11-16T12:00:00Z'},workloads:empty?[]:[{name:'web',confidence:{coverage:75,factors:keys.map(key=>({key,available:key!=='recovery'}))}}]};
            }
            if(insights && path.endsWith('/health')){if(insights==='unavailable')throw Error('Synthetic health unavailable');return {cpuThreads:8,memoryUsed:1024**3,memoryTotal:8*1024**3,version:'6.20',pools:[{name:'default',driver:'btrfs',status:'Created',used:10*1024**3,total:100*1024**3}]};}
            if(insights && path.startsWith('/api/operations/recommendations?')){if(insights==='unavailable')throw Error('Synthetic states unavailable');return {...recommendationStates};}
            if(insights && path.startsWith('/api/operations/recommendations/')&&options.method==='PUT'){const body=JSON.parse(options.body);recommendationWrites.push(body);recommendationStates[decodeURIComponent(path.split('/').pop())]={status:body.status};return {status:body.status};}
            if(releases && path==='/healthz')return {ok:true,app:'incus-control'};
            if(releases && path==='/build-info.json')return {schemaVersion:1,app:'incus-control',version:'0.2.0',revision:'a'.repeat(40),paletteSha256:releasePalette,builtAt:'2026-11-16T00:00:00Z'};
            if(diagnostics && path.endsWith('/instances/web/snapshots'))return {snapshots:diagnostics==='missing'?[]:[{name:'manual-check',createdAt:new Date(diagnosticTime-1500).toISOString(),stateful:false,expiresAt:null}],schedule:{}};
            if (path === '/api/alerts') return { active: live ? [{ key: 'lab:memory:web', rule: 'instance-memory', serverId: 'lab', subject: 'web', severity: 'warning', title: 'Memory above 85%', message: 'web uses 86% of its memory limit.' }] : [], history: [] };
            if (path.endsWith('/logs')) return { tabs: [{ source: 'console' }, { source: 'lxc.log' }] };
            if (path.endsWith('/logs/console')) {
                if (delayRead) await new Promise(resolve => { releaseRead = resolve; });
                return { content: 'boot line\nnormal line\n' };
            }
            if (path.endsWith('/logs/lxc.log')) return { content: 'container startup snapshot\n' };
            if (path.endsWith('/cluster')) return { enabled: false, members: [] };
            return [];
        },
        async logFollowSocket() {
            counts.follow++;
            const socket = new WebSocket(`ws://127.0.0.1:${upstream.address().port}`);
            socket.on('error', () => {}); return socket;
        },
    };
    const peerApps=releases?Object.fromEntries(['backups','deploy','monitoring'].map(id=>[id,{name:id,publicUrl:`https://${id}.invalid`}])):{};
    const app = createApp({ dataDir, ...(deployIssue?{deployUrl:'https://deploy.invalid',deployUsername:'d',deployPassword:'p'}:{}), ...(history?{monitoringUrl:'https://monitor.invalid',monitorUsername:'m',monitorPassword:'p'}:{}), ...(display?{displayUsername:'wall',displayPassword:'pw'}:{}), sessionSecret: 'test-log-session-'.repeat(4), controlUrl: 'https://control.invalid', siteUrl:releases?'https://site.invalid':undefined, apps: peerApps, ...(hosts?{hostsUrl:'http://hosts.invalid',hostsToken:'h'.repeat(40)}:{}), ...(activity?{backupsUrl:'https://backups.invalid',backupsToken:'b'.repeat(40)}:{}) }, { clientFactory: origin => {
        // deployIssue: Deploy lists deployments but its Control account has two-factor on.
        if(deployIssue&&origin==='https://deploy.invalid')return {login:async()=>({}),request:async p=>{if(p==='/api/servers')throw Object.assign(new Error('Upstream HTTP 502'),{status:502,upstreamMessage:'Failed to reach Incus Control',upstreamReason:'control-two-factor'});return [{id:'d1',serverId:'lab',serverName:'Synthetic lab',instanceName:'web',templateName:'Nginx',status:'created',deployedAt:'2026-11-19T10:00:00Z'}];}};
        if(history&&origin==='https://monitor.invalid')return monitoringFake;
        if(hosts&&origin==='http://hosts.invalid')return hostsRunner;
        if(activity&&origin==='https://backups.invalid')return {request:async p=>{if(p.startsWith('/api/status/activity'))return {schemaVersion:1,events:[{at:'2026-11-24T21:00:00Z',actor:'alice',action:'Backup run cancelled',subject:'gitlab',outcome:'info',detail:'Incus restarted on lab04'},{at:'2026-11-24T17:26:49Z',actor:'alice',action:'Backup needs review',subject:'gitlab',outcome:'warning',detail:'Export stopped: Streaming archive exceeds its reviewed bound (24 GiB).'}]};throw Object.assign(new Error('not here'),{status:503});}};
        if(!releases||origin==='https://control.invalid')return control;
        const id=new URL(origin).hostname.split('.')[0],app='anvilonix-'+id;
        return {request:async path=>{
            calls.push({path,method:'GET'});
            if(path==='/healthz')return {ok:true,app,version:'1.0.0'};
            if(path==='/build-info.json'){
                if(id==='deploy'&&releases==='legacy')throw Object.assign(new Error('Metadata not found'),{status:404});
                return {schemaVersion:1,app,version:'1.0.0',revision:(id==='monitoring'?'c':'a').repeat(40),paletteSha256:id==='monitoring'?'d'.repeat(64):releasePalette,builtAt:'2026-11-16T00:00:00Z',secret:'do-not-copy'};
            }
            return [];
        }};
    }});
    await app.locals.native.ready;
    const server = http.createServer(app); app.locals.attachConsoles(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`, serviceMemory, runMemory, alertWrites, historyCalls, tfa, opsState, pushState, counts, calls, expiryWrites, imageWrites, assistantCalls, gitopsCalls: gitopsRepo.calls, hostsCalls: hostsRunner.calls, publishCalls, hostsRunner, recommendationWrites,
        releaseInsights(){releaseInsights?.();},
        send(data) { for (const socket of peers.clients) if (socket.readyState === WebSocket.OPEN) socket.send(data); },
        disconnect() { for (const socket of peers.clients) socket.close(); },
        delayFollow() { delayFollow = true; },
        releaseFollow() { delayFollow = false; releaseFollow?.(); },
        delayRead() { delayRead = true; },
        releaseRead() { delayRead = false; releaseRead?.(); },
        async close() {
            releaseInsights?.(); releaseRead?.(); releaseFollow?.(); for (const socket of peers.clients) socket.terminate(); peers.close();
            server.closeAllConnections?.(); upstream.closeAllConnections?.(); server.close(); upstream.close();
            // The stream-close audit finishes asynchronously after page.close().
            for (let attempt = 0; attempt < 100; attempt++) {
                const jobs = await app.locals.native.operations();
                if (!jobs.some(job => job.kind === 'log-follow-session' && job.status === 'running')) break;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
        },
    };
}

// Synthetic Control failure model for the standalone topology fixture.
function failureFixture(member,reserve){
  const GiB=1024**3,summary={displaced:1,stopped:0,relocatable:0,noCapacity:0,needsRestore:1,pinned:0,unknown:0,services:{affected:1,down:1,recoverable:0,unknown:0}};
  return {schemaVersion:1,readOnly:true,generatedAt:new Date().toISOString(),snapshotAt:new Date().toISOString(),server:{id:'lab',name:'Synthetic lab'},member,standalone:true,
    reservePercent:Number(reserve),includeInferred:false,complete:false,incompleteSources:[{name:'pools',status:'unavailable'}],unknownPlacement:[],survivors:[],
    quorum:{status:'not-applicable',databaseMembers:null,surviving:null},summary,
    workloads:[{name:'web',status:'Running',running:true,outcome:'needs-restore',reason:'A standalone server has no other host. Its workloads return only with the host or from backup. '+'long-explanation-'.repeat(8),pool:'default',demandBytes:2*GiB,unbounded:false,placement:null,recovery:{latestBackupAt:'2026-11-17T01:00:00Z',lastRunStatus:'success',remoteStatus:'success',ambiguous:false,path:'do-not-copy'}}],
    survivorLoad:[],services:[{id:'app',label:'Frontend',outcome:'needs-restore',evidence:'declared',via:['web']}],recovery:{status:'available',checkedAt:new Date().toISOString()},
    uncertainties:['This is a model, not a test.']};
}

// GitOps: one connection's repository settings, declared files, drift and audit rows,
// as Control would keep them. A sync turns the declared instance file into drift.
// Anvilonix Hosts: member-a answers a scan with updates; member-b refuses the runner key
// until fixMemberB(). An OS update run advances one host event each time it is read.
function hostsMemory(){
    const calls=[],hosts=[],results={},runs=[];let memberBFixed=false,plansMissing=false;
    const keys={'10.0.0.1':'SHA256:member-a-ed25519','10.0.0.2':'SHA256:member-b-ed25519'};
    const fail=(status,upstreamMessage)=>{throw Object.assign(new Error(upstreamMessage),{status,upstreamMessage});};
    return {calls,fixMemberB(){memberBFixed=true;},removePlans(){plansMissing=true;},async request(path,options={}){
        const method=options.method||'GET',body=options.body?JSON.parse(options.body):undefined;calls.push({path,method,body});
        if(path==='/api/key')return {publicKey:'ssh-ed25519 AAAAsynthetic anvilonix-hosts',fingerprint:'SHA256:runner-key',sourceAddress:null,setupScript:"sudo sh -eu <<'ANVILONIX'\nid anvilonix-hosts >/dev/null 2>&1 || useradd --system anvilonix-hosts\nANVILONIX"};
        const active=runs.find(r=>r.status==='running');
        if(path==='/api/hosts')return {hosts,results,scanning:false,activeRun:active||null};
        if(path==='/healthz')return {ok:true,app:'anvilonix-hosts',version:'0.2.0'};
        if(path.startsWith('/api/plans/os-update')&&plansMissing)throw Object.assign(new Error('Upstream HTTP 404'),{status:404});
        if(path.startsWith('/api/plans/incus-upgrade')){const connection=new URL(path,'http://x').searchParams.get('connection'),mine=hosts.filter(h=>h.connection===connection),problems=[];
            const members=mine.map(h=>{const r=results[connection]?.[h.member];if(!r?.ok)problems.push(`${h.member}: the last scan failed. Fix it and scan again.`);return {member:h.member,checkedAt:r?.checkedAt||null,incus:{installed:r?.incus?.installed||null,candidate:r?.incus?.candidate||null,held:[]}};});
            return {kind:'incus-upgrade',connection,members,skipped:[],target:'1:6.19-debian12-202611150000',problems,ready:!problems.length,revision:'incus-'+JSON.stringify(members).length};}
        if(path==='/api/runs/incus-upgrade'){if(active)fail(409,'another host run is in progress; try again when it finishes');const members=hosts.filter(h=>h.connection===body.connection).map(h=>h.member);
            const run={id:'0f0e0d0c-0b0a-4908-8706-0504030201'+String(runs.length).padStart(2,'0'),kind:'incus-upgrade',version:'1:6.19-debian12-202611150000',target:body.connection,user:body.user,status:'running',members,skipped:[],stopRequested:false,startedAt:new Date().toISOString(),endedAt:null,events:[...members.map(m=>['start',m]),...members.map(m=>['done',m])],step:0,log:'PLAY [Check every member before installing] ****\n'};
            runs.unshift(run);const {events,step,log,...view}=run;return view;}
        if(path.startsWith('/api/plans/os-update')){const connection=new URL(path,'http://x').searchParams.get('connection'),mine=hosts.filter(h=>h.connection===connection),problems=[];
            const members=mine.map(h=>{const r=results[connection]?.[h.member];if(!r)problems.push(`${h.member} has not been scanned yet. Scan it first.`);else if(!r.ok)problems.push(`${h.member}: the last scan failed (${r.error}). Fix it and scan again.`);return {member:h.member,address:h.address,port:22,fingerprint:h.hostKey.fingerprint,checkedAt:r?.checkedAt||null,pending:r?.packages?.pending??null,security:r?.packages?.security??null,rebootRequired:r?.rebootRequired??null};});
            return {connection,standalone:false,members,problems,ready:!problems.length,revision:'rev-'+JSON.stringify(members).length};}
        if(path==='/api/runs/os-update'){if(active)fail(409,'another host run is in progress; try again when it finishes');const members=hosts.filter(h=>h.connection===body.connection).map(h=>h.member);
            const run={id:'0f0e0d0c-0b0a-4908-8706-0504030201'+String(runs.length).padStart(2,'0'),kind:'os-update',target:body.connection,user:body.user,status:'running',members,stopRequested:false,startedAt:new Date().toISOString(),endedAt:null,events:members.flatMap(m=>[['start',m],...(m==='member-a'?[['reboot',m]]:[]),['done',m]]),step:0,log:'PLAY [Update Incus hosts one at a time] ****\n'};
            runs.unshift(run);const {events,step,log,...view}=run;return view;}
        if(path==='/api/runs')return runs.map(({events,step,log,...v})=>v);
        const runPath=path.match(/^\/api\/runs\/([0-9a-f-]{36})(\/output|\/stop)?/);
        if(runPath){const run=runs.find(r=>r.id===runPath[1]);if(!run)fail(404,'No such run');
            if(runPath[2]==='/stop'){if(run.status!=='running')fail(409,'that run is not in progress');run.stopRequested=true;const {events,step,log,...v}=run;return v;}
            if(runPath[2]==='/output'){const offset=Number(new URL(path,'http://x').searchParams.get('offset'))||0;return {text:run.log.slice(offset),offset:run.log.length};}
            if(run.status==='running'){const next=run.events[run.step];
                if(!next)run.status='success';
                else if(next[0]==='start'&&run.stopRequested&&run.step>0)run.status='stopped';
                else{run.log+=`TASK [${next[0]==='start'?'Report the host being updated':next[0]==='reboot'?'Reboot':'Report the host as done'}] ****\nok: [h0] => {\n    "msg": "ANVILONIX host-${next[0]} ${next[1]}"\n}\n`;run.step++;}
                if(run.status!=='running')run.endedAt=new Date().toISOString();}
            const state=Object.fromEntries(run.members.map(m=>[m,'pending']));let current=null;
            for(const [e,m] of run.events.slice(0,run.step)){state[m]={start:'updating',reboot:'rebooting',done:'done'}[e];current=e==='done'?null:m;}
            const {events,step,log,...v}=run;return {run:v,progress:{hosts:run.members.map(m=>({member:m,state:state[m]})),current}};}
        if(path==='/api/keyscan'){if(!keys[body.address])fail(502,`no SSH host key received from ${body.address}:${body.port}`);return {reviewId:'review-'+body.address,address:body.address,port:body.port,keys:[{type:'ssh-rsa',fingerprint:'SHA256:rsa-'+body.address},{type:'ssh-ed25519',fingerprint:keys[body.address]}]};}
        const pin=path.match(/^\/api\/hosts\/([^/]+)\/([^/]+)$/);
        if(pin&&method==='PUT'){const address=body.reviewId.replace('review-','');const entry={connection:pin[1],member:pin[2],address,port:22,hostKey:{type:body.fingerprint.includes('rsa')?'ssh-rsa':'ssh-ed25519',fingerprint:body.fingerprint},pinnedAt:new Date().toISOString(),pinnedBy:body.user};hosts.push(entry);return entry;}
        if(pin&&method==='DELETE'){const i=hosts.findIndex(h=>h.connection===pin[1]&&h.member===pin[2]);if(i<0)fail(404,'That host is not set up');hosts.splice(i,1);delete results[pin[1]]?.[pin[2]];return {ok:true};}
        if(path==='/api/scan'){const checkedAt=new Date().toISOString(),out={};for(const h of hosts.filter(h=>(!body.connection||h.connection===body.connection)&&(!body.member||h.member===body.member))){
            const r=h.member==='member-a'?{checkedAt,ok:true,error:null,packages:{pending:12,security:3},rebootRequired:true,incus:{installed:'1:6.18-debian12-202611010000',candidate:'1:6.19-debian12-202611150000',running:'6.18',zabbly:true},kernel:'6.1.0-28-amd64',uptimeSeconds:86400,serverName:'member-a',memberMatches:true}
                :memberBFixed?{checkedAt,ok:true,error:null,packages:{pending:4,security:0},rebootRequired:false,incus:{installed:'1:6.18-debian12-202611010000',candidate:'1:6.19-debian12-202611150000',running:'6.18',zabbly:true},kernel:'6.1.0-28-amd64',uptimeSeconds:86400,serverName:'member-b',memberMatches:true}
                :{checkedAt,ok:false,error:'SSH refused the runner key. Run the setup script on this host.'};
            (results[h.connection]||={})[h.member]=r;(out[h.connection]||={})[h.member]=r;}
            return {run:{status:Object.values(out).some(m=>Object.values(m).some(r=>!r.ok))?'failed':'success'},results:out};}
        throw new Error('unexpected hosts call '+path);
    }};
}
function gitopsMemory(){
    const calls=[],files=new Map([['instance:web','name: web\ntype: container\nimage: debian/12/cloud\ncpu: "2"\n']]),audit=[];
    let config={serverId:'lab',url:'',branch:'main',path:'',enabled:false,intervalMinutes:10,autoApplyInstanceConfig:false,tokenConfigured:false,lastRunAt:null,lastOk:null,lastError:null},drift=[];
    const fail=(status,error)=>{throw Object.assign(new Error(`Upstream HTTP ${status}`),{status,upstreamMessage:error});};
    const log=(action,resource)=>audit.unshift({timestamp:new Date().toISOString(),username:'alice',role:'admin',action,resource,outcome:'success',status:200});
    async function request(path,options={}){
        const method=options.method||'GET',body=options.body?JSON.parse(options.body):null,u=new URL(path,'http://x');
        calls.push({path,method,body});
        if(u.pathname==='/api/operations/audit')return [...audit,{action:'instance.start',username:'bob'}];
        if(u.pathname==='/api/gitops/drift')return {drift};
        if(u.pathname==='/api/gitops/config/lab'){if(method==='PUT'){const {token,...rest}=body;config={...config,...rest,tokenConfigured:config.tokenConfigured||!!token};return {ok:true,config};}return {config:config.url?config:null};}
        if(u.pathname==='/api/gitops/config/lab/sync-now'){config={...config,lastRunAt:new Date().toISOString(),lastOk:true};drift=files.has('instance:web')?[{id:'drift-web-0001',serverId:'lab',detectedAt:config.lastRunAt,status:'pending',kind:'update_instance_config',resourceName:'web',instance:'web',description:'Update "web" on Synthetic lab to match its declared GitOps spec (cpu)',rollback:'To undo: revert the repo file.',diff:[{field:'cpu',oldValue:'1',newValue:'2'}],intent:{cpu:'2'}},{id:'drift-old-00001',serverId:'lab',detectedAt:config.lastRunAt,status:'pending',kind:'delete_instance',resourceName:'old',instance:'old',description:'Delete instance "old" on Synthetic lab'}]:[];return {ok:true,drift};}
        const approve=u.pathname.match(/^\/api\/gitops\/drift\/([^/]+)\/(approve|reject)$/);
        if(approve){const item=drift.find(d=>d.id===approve[1]);if(!item)fail(404,'gone');drift=drift.filter(d=>d!==item);if(approve[2]==='approve')log(`${item.kind}.viaGitOps`,item.resourceName);return {ok:true};}
        if(u.pathname==='/api/gitops/config/lab/files')return {files:[...files.keys()].map(k=>{const [kind,name]=k.split(':');return {kind,name,path:`servers/Synthetic lab/${kind}s/${name}.yaml`};})};
        if(u.pathname==='/api/gitops/config/lab/file'){
            if(method==='PUT'){if(!new RegExp(`^name: ${body.name}$`,'m').test(body.content))fail(400,'the YAML name must match');files.set(`${body.kind}:${body.name}`,body.content);log('gitops.file.update',body.name);return {ok:true,path:`servers/lab/${body.name}.yaml`};}
            const key=`${u.searchParams.get('kind')}:${u.searchParams.get('name')}`;
            if(method==='DELETE'){if(!files.delete(key))fail(404,'file not found');log('gitops.file.delete',u.searchParams.get('name'));return {ok:true};}
            return {path:'p',content:files.get(key)??'',exists:files.has(key)};
        }
        if(u.pathname==='/api/gitops/config/lab/file/revert')fail(409,'this file has no previous version to revert to');
        fail(404,'unknown');
    }
    return {request,calls};
}
