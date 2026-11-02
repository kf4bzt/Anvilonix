import {BlockList,isIP} from 'node:net';

// An explicit allowlist takes precedence over the legacy hop-count setting.
export function proxyTrust(config){
  const cidrs=config.trustedProxyCidrs||[];
  if(!Array.isArray(cidrs)||cidrs.length>32)throw Error('TRUSTED_PROXY_CIDRS must contain at most 32 CIDRs');
  if(!cidrs.length)return config.trustProxy||false;
  const blocks=new BlockList();
  for(const cidr of cidrs){
    if(typeof cidr!=='string')throw Error('Invalid trusted proxy CIDR');
    const [address,prefix,...extra]=cidr.split('/'),family=isIP(address),bits=family===4?32:128;
    if(!family||extra.length||!/^\d+$/.test(prefix||'')||Number(prefix)<1||Number(prefix)>bits)throw Error('Use explicit trusted proxy CIDRs; a catch-all /0 is not allowed');
    blocks.addSubnet(address,Number(prefix),family===4?'ipv4':'ipv6');
  }
  return address=>{const ip=address.replace(/^::ffff:/i,'');const family=isIP(ip);return !!family&&blocks.check(ip,family===4?'ipv4':'ipv6');};
}

// HTTPS gets Secure cookies automatically. Explicit true retains HTTPS-only mode;
// allowing HTTP does not force HTTPS session cookies to become insecure.
export const sessionCookieSecurity=config=>config.cookieSecure===true?true:undefined;
