import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import test from 'node:test';
import { configuredApp } from '../server/app.mjs';
import { s3Storage } from '../server/storage.mjs';

test('private workspace supports upload, preview, rename, download history, and deletion', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'cfm-test-'));
  const server = configuredApp({ STORAGE_MODE: 'local', DATA_DIR: directory }).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    const path = relative(await realpath(tmpdir()), await realpath(directory));
    assert.ok(!isAbsolute(path) && path.startsWith('cfm-test-') && !path.includes('..'));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;

  const call = (path, { method, cookie, json, body, headers } = {}) => fetch(origin + '/api' + path, {
    method, headers: { ...(cookie && { Cookie: cookie }), ...(json && { 'Content-Type': 'application/json' }), ...headers },
    body: json ? JSON.stringify(json) : body,
  });
  async function register(email) {
    const response = await call('/auth/register', { method: 'POST', json: { email, password: 'samplepassword123' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const first = await register('first@example.test');
  const second = await register('second@example.test');
  assert.equal((await call('/files')).status, 401);
  assert.equal((await call('/files', { method: 'POST', cookie: first, headers: { Origin: 'https://example.test' }, json: {} })).status, 403);
  assert.equal((await call('/files', { method: 'POST', cookie: first, json: { name: '../draft.txt', size: 5, mime: 'text/plain' } })).status, 400);
  const start = await call('/files', { method: 'POST', cookie: first, json: { name: 'draft.txt', size: 5, mime: 'text/plain' } });
  assert.equal(start.status, 201);
  const { id, headers } = await start.json();
  const filePath = '/files/' + id;
  assert.equal((await call(filePath + '/complete', { method: 'POST', cookie: first })).status, 409);
  assert.equal((await call(filePath + '/bytes', { method: 'PUT', cookie: second, body: 'hello', headers })).status, 404);
  assert.equal((await call(filePath + '/bytes', { method: 'PUT', cookie: first, body: 'bad', headers })).status, 400);
  assert.equal((await call(filePath + '/bytes', { method: 'PUT', cookie: first, body: 'hello', headers })).status, 204);
  assert.equal((await call(filePath + '/bytes', { method: 'PUT', cookie: first, body: 'other', headers })).status, 409);
  assert.equal((await call(filePath + '/complete', { method: 'POST', cookie: first })).status, 200);
  assert.equal((await call(filePath + '/complete', { method: 'POST', cookie: first })).status, 200);
  assert.equal((await call(filePath + '/link', { cookie: second })).status, 404);
  assert.equal((await call(filePath + '/bytes', { cookie: second })).status, 404);
  assert.equal((await call(filePath, { method: 'DELETE', cookie: second })).status, 404);
  assert.equal((await (await call('/files', { cookie: second })).json()).files.length, 0);
  const preview = await call(filePath + '/bytes?disposition=preview', { cookie: first });
  assert.equal(await preview.text(), 'hello');
  assert.match(preview.headers.get('content-disposition'), /^inline/);
  const renamed = await call(filePath, { method: 'PATCH', cookie: first, json: { name: 'final.txt' } });
  assert.equal((await renamed.json()).name, 'final.txt');
  const link = await (await call(filePath + '/link', { cookie: first })).json();
  const download = await fetch(origin + link.url, { headers: { Cookie: first } });
  assert.match(download.headers.get('content-disposition'), /attachment.*final\.txt/);
  assert.equal(await download.text(), 'hello');
  assert.equal((await call(filePath, { method: 'DELETE', cookie: first })).status, 204);
  assert.equal((await call(filePath, { method: 'DELETE', cookie: first })).status, 204);
  assert.equal((await call(filePath + '/bytes', { cookie: first })).status, 404);
  const { files, activity } = await (await call('/files', { cookie: first })).json();
  assert.equal(files.length, 0);
  assert.deepEqual(activity.map(({ kind }) => kind), ['deleted', 'download requested', 'renamed', 'uploaded']);
  assert.equal((await call('/auth/logout', { method: 'POST', cookie: first })).status, 204);
  assert.equal((await call('/files', { cookie: first })).status, 401);
});

test('S3 signatures bind upload size, type, and the condition against overwrites', async () => {
  const storage = s3Storage({
    region: 'us-east-1', bucket: 'example-cloud-manager-test',
    credentials: { accessKeyId: 'fake-test-key', secretAccessKey: 'fake-test-secret' },
  });
  const file = { key: 'cloud-files/unique-id', mime: 'text/plain', size: 5, name: 'report.txt' };
  const upload = await storage.upload(file);
  const params = new URL(upload.url).searchParams;
  assert.equal(params.get('X-Amz-Expires'), '300');
  assert.equal(upload.headers['If-None-Match'], '*');
  const signed = params.get('X-Amz-SignedHeaders').split(';');
  for (const header of ['content-type', 'content-length', 'if-none-match']) assert.ok(signed.includes(header), header);
  const download = new URL(await storage.link(file, false));
  assert.equal(download.searchParams.get('X-Amz-Expires'), '60');
  assert.match(download.searchParams.get('response-content-disposition'), /attachment.*report\.txt/);
});
