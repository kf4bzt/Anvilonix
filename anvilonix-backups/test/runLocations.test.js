import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteLocation, describeRunLocation } from '../lib/runLocations.js';
const run={sourceId:'source',instance:'vm',name:'backup'};
const path='/storage/source/vm/backup.tar.gz';
test('destination labels include actual object keys but exclude credentials',()=>{
 const target={type:'s3',secretEnc:'encrypted',config:{endpoint:'https://user:password@nas.example:9000/?token=secret',bucket:'backups',accessKey:'private'}};
 assert.equal(remoteLocation(target,'source','vm','backup'),'S3 nas.example:9000 / backups/source/vm/backup.tar.gz');
 assert.equal(remoteLocation({type:'sftp',config:{host:'nas',path:'/exports/',username:'private'}},'source','vm','backup'),'SFTP nas (port 22) — /exports/source/vm/backup.tar.gz');
});
test('legacy destinations are inferred only from current storage and labelled accordingly',async()=>{
 const storage={location:()=>path,stat:async()=>({size:42})};
 const info=await describeRunLocation(run,storage);
 assert.equal(info.local,path);assert.match(info.availability,/historical destination not recorded/);
 assert.equal((await describeRunLocation({...run,localLocation:path},storage)).availability,'Archive present');
});
test('retained history distinguishes removed archives, changed roots and failed reads',async()=>{
 const storage={location:()=>path,stat:async()=>{throw Object.assign(Error(),{code:'ENOENT'});}};
 assert.match((await describeRunLocation({...run,localLocation:path},storage)).availability,/no longer present/);
 assert.match((await describeRunLocation(run,storage)).availability,/historical destination unknown/);
 const old=await describeRunLocation({...run,localLocation:'/old/file'},storage);
 assert.equal(old.local,'/old/file');assert.match(old.availability,/not checked/);
 storage.stat=async()=>{throw Object.assign(Error(),{code:'EACCES'});};
 assert.match((await describeRunLocation(run,storage)).availability,/could not be checked/);
 assert.equal((await describeRunLocation({...run,name:''},storage)).local,'Not recorded');
});
