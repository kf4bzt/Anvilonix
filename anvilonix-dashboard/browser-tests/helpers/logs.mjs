import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../app.js';

export async function startLogDashboard({ stopped = false, snapshotPolicy = false, snapshotExpiry = false, imageCleanup = false, resources = false } = {}) {
    const dataDir = await mkdtemp(join(tmpdir(), 'dashboard-live-logs-'));
    const counts = { opened: 0, closed: 0, follow: 0, input: 0 }, calls = [], expiryWrites = [], imageWrites = [];
    let releaseRead, releaseFollow, delayRead = false, delayFollow = false;
    const upstream = http.createServer(), peers = new WebSocketServer({ server: upstream });
    peers.on('connection', socket => {
        counts.opened++; socket.send(Buffer.from('live connection started\n'));
        socket.on('message', () => counts.input++); socket.on('close', () => counts.closed++);
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const instance = { name: 'web', status: stopped ? 'Stopped' : 'Running', type: 'container', host: 'member-a', config: { 'volatile.uuid': 'synthetic-web' } };
    const control = {
        login: async () => ({ username: 'alice', role: 'admin' }),
        async request(path, options = {}) {
            calls.push({ path, method: options.method || 'GET' });
            if (path === '/api/me') return { username: 'alice', role: 'admin' };
            if (path === '/api/servers') return [{ id: 'lab', name: 'Synthetic lab', apiUrl: 'https://control.invalid:8443', fingerprint: 'a'.repeat(64) }];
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
            if(imageCleanup && (path.endsWith('/image-cleanup/options')||path.endsWith('/image-cleanup/preview'))){
                const eligible={fingerprint:'a'.repeat(64),alias:'cached-linux',description:'Cached Linux',type:'container',size:1024**3,cached:true,eligible:true,reasons:[]};
                const protectedImage={...eligible,fingerprint:'b'.repeat(64),alias:'keep-me',description:'Aliased Linux',eligible:false,reasons:['Has aliases']};
                const candidates=imageCleanup==='empty'?[]:[eligible];
                return {revision:'image-review',images:imageCleanup==='empty'?[protectedImage]:[eligible,protectedImage],candidates,estimatedBytes:candidates.length*1024**3,blockers:imageCleanup==='busy'?['Wait for active Incus operations to finish before reviewing image cleanup.']:[],warnings:['Deletion does not remove instances or snapshots. Image sizes do not guarantee reclaimed space.']};
            }
            if(imageCleanup && path.endsWith('/image-cleanup')&&options.method==='POST'){imageWrites.push(JSON.parse(options.body));return {removed:1,estimatedBytes:1024**3};}
            if(resources && path.endsWith('/resources'))return {networks:Array.from({length:35},(_,n)=>({name:'incusbr'+n,type:'bridge',managed:true})),pools:[{name:'default',driver:'btrfs',status:'Created',used:1024**3,total:100*1024**3}],profiles:[{name:'default',description:'Shared default profile',usedBy:1}]};
            if(resources && path.endsWith('/cluster'))return {enabled:true,members:[{name:'member-with-a-long-infrastructure-hostname',status:'Online',roles:['database','database-leader'],cpuThreads:32,memoryTotal:128*1024**3,incusVersion:'6.20-long-version-for-layout-check'}]};
            if(resources && /\/networks\/incusbr[0-9]+$/.test(path))return {name:path.split('/').pop(),type:'bridge',managed:true,status:'Created',config:{'ipv4.address':'10.0.0.1/24'},used_by:[]};
            if(resources && path.endsWith('/profiles/default'))return {name:'default',description:'Shared default profile',config:{'limits.cpu':'2'},devices:{root:{type:'disk',pool:'default',path:'/'}},used_by:[]};
            if (path === '/api/alerts') return { active: [], history: [] };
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
    const app = createApp({ dataDir, sessionSecret: 'test-log-session-'.repeat(4), controlUrl: 'https://control.invalid', apps: {} }, { clientFactory: () => control });
    await app.locals.native.ready;
    const server = http.createServer(app); app.locals.attachConsoles(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`, counts, calls, expiryWrites, imageWrites,
        send(data) { for (const socket of peers.clients) if (socket.readyState === WebSocket.OPEN) socket.send(data); },
        disconnect() { for (const socket of peers.clients) socket.close(); },
        delayFollow() { delayFollow = true; },
        releaseFollow() { delayFollow = false; releaseFollow?.(); },
        delayRead() { delayRead = true; },
        releaseRead() { delayRead = false; releaseRead?.(); },
        async close() {
            releaseRead?.(); releaseFollow?.(); for (const socket of peers.clients) socket.terminate(); peers.close();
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
