import {gzipSync} from 'node:zlib';import tar from 'tar-stream';
export const volumeText='name: data\npool: work\nbackend: btrfs\noptimized: true\ntype: custom\nconfig:\n  volume:\n    name: data\n    type: custom\n    content_type: filesystem\n    config:\n      size: 8GiB\n';
export async function volumeTar(){const p=tar.pack();p.entry({name:'backup/index.yaml',mtime:new Date(0)},volumeText);p.entry({name:'backup/volume/data',mtime:new Date(0)},'hello');p.finalize();const c=[];for await(const b of p)c.push(b);return gzipSync(Buffer.concat(c));}

