import { Client } from 'minio';

export function s3Uploader(config, secret) {
  const client = new Client({
    endPoint: config.endpoint,
    port: config.port ? Number(config.port) : undefined,
    useSSL: config.useSSL !== false,
    region: config.region || 'us-east-1',
    accessKey: secret.accessKey,
    secretKey: secret.secretKey,
  });
  const bucket = config.bucket;
  return {
    // The size must be passed explicitly: minio-js's own fallback (stat the
    // stream when size is omitted) is dead code in the installed version —
    // it defaults size to its 5TiB max *before* checking whether to stat the
    // stream, so an unsized call silently inflates the computed part size to
    // ~560MB instead of a sane one, buffering an entire multi-GB backup into
    // memory when the upload can't drain as fast as local disk reads it.
    async upload(stream, key, size) { await client.putObject(bucket, key, stream, size); },
    async list(prefix) {
      return new Promise((resolve, reject) => {
        const keys = [];
        const s = client.listObjectsV2(bucket, prefix, true);
        s.on('data', (o) => { if (o.name) keys.push(o.name); });
        s.on('end', () => resolve(keys));
        s.on('error', reject);
      });
    },
    async remove(key) { await client.removeObject(bucket, key); },
    async test() { if (!(await client.bucketExists(bucket))) throw Object.assign(new Error('bucket not found'), { expose: true }); },
  };
}
