import {Client} from 'minio';
import http from 'node:http';
import https from 'node:https';
import {createHash} from 'node:crypto';

export const S3_PART_SIZE=32*1024**2;
export const S3_MAX_BYTES=312*1024**3;
const fail=message=>Object.assign(new Error(message),{statusCode:400,expose:true});
export function s3Identity(target){return createHash('sha256').update(JSON.stringify({type:target.type,endpoint:target.config?.endpoint,port:Number(target.config?.port)||(target.config?.useSSL===false?80:443),useSSL:target.config?.useSSL!==false,region:target.config?.region||'us-east-1',bucket:target.config?.bucket})).digest('hex');}
export function validateS3Config(config,secret){
 if(!config||typeof config.endpoint!=='string'||!config.endpoint||/[\s/@?#]/.test(config.endpoint)||config.endpoint.includes('://'))throw fail('S3 endpoint must be a hostname or IP without a URL path');
 if(config.port!==undefined&&config.port!==''&&(!Number.isInteger(Number(config.port))||Number(config.port)<1||Number(config.port)>65535))throw fail('Invalid S3 port');
 if(typeof config.bucket!=='string'||!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket))throw fail('Invalid S3 bucket name');
 if(config.region!==undefined&&(typeof config.region!=='string'||!/^[A-Za-z0-9-]{1,80}$/.test(config.region)))throw fail('Invalid S3 region');
 if(config.useSSL!==undefined&&typeof config.useSSL!=='boolean')throw fail('Invalid S3 TLS setting');
 if(!secret?.accessKey||!secret?.secretKey||[secret.accessKey,secret.secretKey,secret.sessionToken||''].some(v=>typeof v!=='string'||v.length>8192))throw fail('S3 access key and secret key are required');
}
// Only public MinIO APIs. Each adapter has private sockets so cancellation can
// stop every pending transfer without affecting another job.
export function s3Storage(target,secret){
 validateS3Config(target.config,secret);
 const c=target.config,bucket=c.bucket,secure=c.useSSL!==false;
 const agent=new (secure?https.Agent:http.Agent)({keepAlive:false,maxSockets:2});
 const transport={request(options,callback){const req=(secure?https:http).request(options,callback);req.setTimeout(90000,()=>req.destroy(new Error('S3 request idle timeout')));return req;}};
 const client=new Client({endPoint:c.endpoint,port:c.port?Number(c.port):undefined,useSSL:secure,region:c.region||'us-east-1',accessKey:secret.accessKey,secretKey:secret.secretKey,...(secret.sessionToken?{sessionToken:secret.sessionToken}:{}),partSize:S3_PART_SIZE,transportAgent:agent,transport,pathStyle:true});
 return {
  identity:s3Identity(target),
  async test(){if(!await client.bucketExists(bucket))throw Error('S3 bucket unavailable');},
  upload:(stream,key)=>client.putObject(bucket,key,stream),
  download:key=>client.getObject(bucket,key),
  async stat(key){const r=await client.statObject(bucket,key);return {size:r.size,mtime:r.lastModified.toISOString(),etag:r.etag,versionId:r.versionId||null};},
  async putManifest(key,value){const data=Buffer.from(JSON.stringify(value));if(data.length>65536)throw Error('Manifest too large');await client.putObject(bucket,key,data,data.length,{'Content-Type':'application/json'});},
  async readManifest(key){const s=await client.getObject(bucket,key);let n=0;const chunks=[];try{for await(const chunk of s){n+=chunk.length;if(n>65536)throw Error('Manifest too large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}finally{s.destroy();}},
  async listManifests(){return new Promise((resolve,reject)=>{const keys=[],stream=client.listObjectsV2(bucket,'anvilonix/v1/',true);let count=0;stream.on('data',o=>{if(++count>20000){stream.destroy(Error('Remote inventory scan limit exceeded'));return;}if(o.name?.endsWith('/manifest.json')){keys.push(o.name);if(keys.length>1000)stream.destroy(Error('Manifest scan limit exceeded'));}});stream.on('error',reject);stream.on('end',()=>resolve(keys));});},
  remove:key=>client.removeObject(bucket,key),
  abort:key=>client.removeIncompleteUpload(bucket,key),
  close:()=>agent.destroy(),
 };
}
