import test from 'node:test';import assert from 'node:assert/strict';
import {runVolumeExport} from '../lib/runVolumeExport.js';
test('volume runner preserves scheduled provenance and defaults manual exports to false',async()=>{
 for(const scheduled of [undefined,true]){
  let passed;const store={appendBackupDiagnostic:async()=>{},updateRun:async()=>{}};
  await runVolumeExport({store,runId:'run',source:{type:'incus'},client:{},plan:{resource:{name:'data'}},intent:{},target:{},secret:{},verify:async()=>{},backupSafety:{run:async(args,work)=>work()},...(scheduled===undefined?{}:{scheduled}),exportVolume:async args=>{passed=args.scheduled;return {archiveId:'archive'};}});
  assert.equal(passed,scheduled===true);
 }
});
