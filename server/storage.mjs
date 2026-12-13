import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const previewable = (mime) => /^image\/(png|jpe?g|gif|webp|avif)$/.test(mime)
  || mime === 'text/plain' || mime === 'text/csv' || mime === 'application/json';

export function contentDisposition(file, preview) {
  const name = file.name.replace(/[^a-zA-Z0-9._ -]/g, '_');
  const utf8 = encodeURIComponent(file.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
  return (preview ? 'inline' : 'attachment') + '; filename="' + name + '"; filename*=UTF-8\'\'' + utf8;
}

export function diskStorage(directory) {
  const files = join(directory, 'objects');
  const ready = mkdir(files, { recursive: true });
  const path = (file) => join(files, file._id);
  return {
    mode: 'local',
    path,
    upload(file) {
      return { url: '/api/files/' + file._id + '/bytes', headers: { 'Content-Type': file.mime } };
    },
    async put(file, body) {
      await ready;
      await writeFile(path(file), body, { flag: 'wx', mode: 0o600 });
    },
    async head(file) {
      try {
        return { size: (await stat(path(file))).size, mime: file.mime };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async remove(file) {
      await rm(path(file), { force: true });
    },
    link(file, preview) {
      return '/api/files/' + file._id + '/bytes?disposition=' + (preview ? 'preview' : 'download');
    },
  };
}

export function s3Storage({ region, bucket, credentials }) {
  const s3 = new S3Client({ region, credentials, requestChecksumCalculation: 'WHEN_REQUIRED' });
  const object = (file) => ({ Bucket: bucket, Key: file.key });
  return {
    mode: 'cloud',
    async upload(file) {
      const command = new PutObjectCommand({
        ...object(file), ContentType: file.mime, ContentLength: file.size, IfNoneMatch: '*',
      });
      const url = await getSignedUrl(s3, command, {
        expiresIn: 300,
        signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
      });
      return { url, headers: { 'Content-Type': file.mime, 'If-None-Match': '*' } };
    },
    async head(file) {
      try {
        const result = await s3.send(new HeadObjectCommand(object(file)));
        return { size: result.ContentLength, mime: result.ContentType };
      } catch (error) {
        if (error.$metadata?.httpStatusCode === 404 || error.name === 'NotFound') return null;
        throw error;
      }
    },
    remove: (file) => s3.send(new DeleteObjectCommand(object(file))),
    link(file, preview) {
      return getSignedUrl(s3, new GetObjectCommand({
        ...object(file),
        ResponseContentDisposition: contentDisposition(file, preview),
        ResponseContentType: preview ? file.mime : 'application/octet-stream',
        ResponseCacheControl: 'private, no-store',
      }), { expiresIn: 60 });
    },
  };
}
