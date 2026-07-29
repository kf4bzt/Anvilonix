import { s3Uploader } from './s3.js';
import { sftpUploader } from './sftp.js';

const trim = (s) => String(s || '').replace(/^\/+|\/+$/g, '');

export function remoteDir(prefix, instance) {
  return [trim(prefix), trim(instance)].filter(Boolean).join('/');
}

export function remoteKey(prefix, instance, backup) {
  const dir = remoteDir(prefix, instance);
  return `${dir ? `${dir}/` : ''}${trim(backup)}.tar.gz`;
}

export function makeUploader(target, secret) {
  if (target.type === 's3') return s3Uploader(target.config || {}, secret || {});
  if (target.type === 'sftp') return sftpUploader(target.config || {}, secret || {});
  throw Object.assign(new Error('unknown target type'), { statusCode: 400, expose: true });
}
