import {readFile} from 'node:fs/promises';
import {createAccessServer} from './access.mjs';
const file=process.env.GATEWAY_ACCESS_FILE;
if(!file)throw Error('Access profile file is required');
const raw=await readFile(file,'utf8');if(raw.length>65536)throw Error('Access inventory too large');
const server=createAccessServer(JSON.parse(raw));
server.listen(8099,'127.0.0.1');
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>process.exit(0)));
