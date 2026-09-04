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
    async upload(stream, key) { await client.putObject(bucket, key, stream); },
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
