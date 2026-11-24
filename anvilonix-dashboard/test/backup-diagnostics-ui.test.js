import test from 'node:test';
import assert from 'node:assert/strict';
import {renderBackupDiagnostics} from '../public/workspace/backup-diagnostics-ui.js';
test('historical and interrupted runs clearly identify missing evidence, and diagnostic labels escape user data',()=>{
 assert.match(renderBackupDiagnostics({run:{},diagnostics:null}),/Historical runs cannot be reconstructed/);
 const text=renderBackupDiagnostics({run:{interrupted:true},diagnostics:{host:'<script>secret</script>',events:[{at:'2026-10-12',phase:'export'}],samples:[{at:'2026-10-12',state:'unavailable',headroomBytes:null,loadPerThread:null}],sampleCount:1,unavailableCount:1}});
 assert.match(text,/timeline is incomplete/);assert.match(text,/reachability unconfirmed/);assert.match(text,/require a host collector/);assert.equal(text.includes('<script>'),false);assert.match(text,/Incus export \/ compression/);
});
test('collector evidence displays CPU, PSI and disk latency while missing rates remain unavailable',()=>{
 const s=renderBackupDiagnostics({run:{status:'success'},diagnostics:{samples:[{collectorState:'connected',state:'ok',cpuPercent:50,ioWaitPercent:5,memoryAvailableBytes:1024**3,ioPressure:12,disks:[{name:'<disk>',awaitMs:null,busyPercent:1,inFlight:0}]}],events:[]}});
 assert.match(s,/CPU 50.0%/);assert.match(s,/I\/O wait 5.0%/);assert.match(s,/I\/O 12.0%/);assert.match(s,/&lt;disk&gt;/);assert.match(s,/Unavailable/);
});
test('S3 and Incus-check phases are named; a phase this Dashboard does not know shows its own name',()=>{
 const text=renderBackupDiagnostics({run:{status:'needs-review'},diagnostics:{host:'lab',events:['export','s3-upload','export-drain','incus-check','needs-review','future-phase'].map(phase=>({at:'2026-11-24T10:56:00Z',phase})),samples:[]}});
 for(const label of ['Incus export / compression','Uploading to S3','Checking with Incus that the export ended','Reading the rest of the export so Incus can finish','Outcome needs inspection','future-phase'])assert.match(text,new RegExp(label.replace(/[/]/g,'\\/')));
 assert.equal(text.includes('Unknown phase'),false);
});
