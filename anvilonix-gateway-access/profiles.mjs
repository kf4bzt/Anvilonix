import {isIP} from 'node:net';
export function validateProfiles(input){
 if(!Array.isArray(input)||input.length>10)throw Error('Invalid Access inventory');
 const ids=new Set(),hosts=new Set();
 for(const p of input){
  if(!p||Object.keys(p).some(k=>!['id','label','hostname','issuer','audience','address','port'].includes(k))||typeof p.id!=='string'||!/^[a-z][a-z0-9-]{0,39}$/.test(p.id)||ids.has(p.id)||hosts.has(p.hostname)||typeof p.label!=='string'||p.label.length>80||typeof p.hostname!=='string'||p.hostname.length>253||!p.hostname.includes('.')||!p.hostname.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))||typeof p.issuer!=='string'||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(p.issuer)||typeof p.audience!=='string'||! /^[a-f0-9]{64}$/.test(p.audience))throw Error('Invalid Access profile');
  const [a,b]=String(p.address).split('.').map(Number);if(isIP(p.address)!==4||!(a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168))||!Number.isInteger(p.port)||p.port<1||p.port>65535||p.port===2019)throw Error('Invalid Access backend binding');
  ids.add(p.id);hosts.add(p.hostname);
 }
 return input.map(p=>({...p}));
}
