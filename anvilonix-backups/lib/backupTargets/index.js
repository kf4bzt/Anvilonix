import { s3Uploader } from './s3.js';
import { sftpUploader } from './sftp.js';

export function makeUploader(target, secret) {
  if (target.type === 's3') return s3Uploader(target.config || {}, secret || {});
  if (target.type === 'sftp') return sftpUploader(target.config || {}, secret || {});
  throw Object.assign(new Error('unknown target type'), { statusCode: 400, expose: true });
}
