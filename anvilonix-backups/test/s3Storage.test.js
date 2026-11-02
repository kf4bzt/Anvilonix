import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {Readable} from 'node:stream';
import {createHash,randomBytes} from 'node:crypto';
import {s3Storage,S3_PART_SIZE,validateS3Config} from '../lib/storageTargets/s3.js';
test('S3 adapter uses signed multipart transfers with fixed part size and supports verified reads',async t=>{
 const objects=new Map(),parts=new Map();let maxPart=0,putParts=0;
 const server=http.createServer(async(req,res)=>{
  try{
   assert.match(req.headers.authorization||'',/^AWS4-HMAC-SHA256/);
   const url=new URL(req.url,'http://test'),key=url.pathname;
   if(req.method==='HEAD'&&key==='/backups'){res.end();return;}
   res.setHeader('content-type','application/xml');
   if(req.method==='GET'&&url.searchParams.has('uploads')){res.end('<ListMultipartUploadsResult><Bucket>backups</Bucket><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>');return;}
   if(req.method==='POST'&&url.searchParams.has('uploads')){res.end(`<InitiateMultipartUploadResult><Bucket>backups</Bucket><Key>${key.slice(9)}</Key><UploadId>upload-one</UploadId></InitiateMultipartUploadResult>`);return;}
   if(req.method==='PUT'){
    const chunks=[];for await(const c of req)chunks.push(c);const data=Buffer.concat(chunks),etag=createHash('md5').update(data).digest('hex');res.setHeader('ETag',`"${etag}"`);
    if(url.searchParams.has('partNumber')){putParts++;maxPart=Math.max(maxPart,data.length);parts.set(Number(url.searchParams.get('partNumber')),data);}else objects.set(key,data);
    res.end();return;
   }
   if(req.method==='POST'&&url.searchParams.has('uploadId')){for await(const _ of req){}objects.set(key,Buffer.concat([...parts.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v)));res.end('<CompleteMultipartUploadResult><Location>test</Location><Bucket>backups</Bucket><Key>large</Key><ETag>"complete"</ETag></CompleteMultipartUploadResult>');return;}
   const data=objects.get(key);if(!data){res.writeHead(404);res.end('<Error><Code>NoSuchKey</Code></Error>');return;}
   res.setHeader('content-length',data.length);res.setHeader('ETag','"complete"');res.setHeader('last-modified','Mon, 19 Oct 2026 12:00:00 GMT');
   res.end(req.method==='HEAD'?undefined:data);
  }catch(e){res.writeHead(500);res.end('<Error><Code>InternalError</Code></Error>');}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const storage=s3Storage({type:'s3',config:{endpoint:'127.0.0.1',port:server.address().port,useSSL:false,region:'garage',bucket:'backups'}},{accessKey:'test-access',secretKey:'test-secret'});t.after(()=>storage.close());
 await storage.test();const data=randomBytes(S3_PART_SIZE+1024**2);
 await storage.upload(Readable.from((function*(){for(let offset=0;offset<data.length;offset+=65536)yield data.subarray(offset,offset+65536);})(),{objectMode:false}),'large');assert.equal(putParts,2);assert.equal(maxPart,S3_PART_SIZE);assert.equal((await storage.stat('large')).size,data.length);
 const cs=[];for await(const c of await storage.download('large'))cs.push(c);assert.equal(createHash('sha256').update(Buffer.concat(cs)).digest('hex'),createHash('sha256').update(data).digest('hex'));
 await storage.putManifest('manifest.json',{status:'completed'});assert.deepEqual(await storage.readManifest('manifest.json'),{status:'completed'});
});
test('S3 configuration supports standard endpoints and regions without accepting credential-bearing URLs',()=>{
 for(const endpoint of ['s3.amazonaws.com','garage.example.test','192.168.1.20'])assert.doesNotThrow(()=>validateS3Config({endpoint,bucket:'backups',region:'us-east-2'},{accessKey:'a',secretKey:'b'}));
 for(const endpoint of ['https://s3.example','user:pass@s3.example','s3.example/path'])assert.throws(()=>validateS3Config({endpoint,bucket:'backups'},{accessKey:'a',secretKey:'b'}));
});
