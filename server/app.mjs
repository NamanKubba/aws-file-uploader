import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { localStore, mongoStore } from './store.mjs';
import { contentDisposition, diskStorage, previewable, s3Storage } from './storage.mjs';

export const maxFileSize = 25 * 1024 * 1024;
const deriveKey = promisify(scrypt);
const cookieName = 'cfm_session';
const oneWeek = 7 * 24 * 60 * 60 * 1000;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const logEvent = (kind, name) => ({ kind, name, at: new Date().toISOString() });
const fail = (status, message) => Object.assign(new Error(message), { status });

function fileName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160
      || /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value) || /^\.+$/.test(value.trim())) {
    throw fail(400, 'Enter a valid file name of up to 160 characters.');
  }
  return value.trim();
}

function credentialInputs(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || typeof password !== 'string' || password.length < 10 || password.length > 128) {
    throw fail(400, 'Enter a valid email and a password of 10–128 characters.');
  }
  return { email, password };
}

function sessionToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)cfm_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function publicFile(file) {
  const { _id: id, name, size, mime, createdAt, state, events } = file;
  return { id, name, size, mime, createdAt, state, events };
}

export function createApp({ store, storage, mode = storage?.mode ?? 'demo', origin, invite } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const json = express.json({ limit: '32kb' });
  const secure = mode === 'cloud';
  const cookie = { httpOnly: true, secure, sameSite: 'strict', path: '/' };
  const attempts = new Map();

  app.use('/api', (req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      try {
        const incoming = new URL(req.headers.origin);
        if (origin ? incoming.origin !== origin : incoming.host !== req.get('host')) {
          return next(fail(403, 'This request came from a different site.'));
        }
      } catch {
        return next(fail(403, 'Invalid request origin.'));
      }
    }
    if (req.method === 'PUT' && req.path.endsWith('/bytes')) return next();
    return json(req, res, next);
  });

  app.get('/api/status', (_req, res) => res.json({ mode, inviteRequired: Boolean(invite), maxFileSize }));
  if (mode === 'demo') {
    app.use('/api', (_req, res) => res.status(404).json({ error: 'This deployment runs the browser demo.' }));
    return app;
  }

  function limitLogin(req, _res, next) {
    const now = Date.now();
    for (const [key, hit] of attempts) {
      if (hit.until <= now) attempts.delete(key);
    }
    const key = req.ip;
    const hit = attempts.get(key) ?? { count: 0, until: now + 60_000 };
    attempts.set(key, hit);
    if (++hit.count > 25) return next(fail(429, 'Too many attempts. Try again in a minute.'));
    next();
  }

  async function startSession(email, res) {
    const token = randomBytes(32).toString('hex');
    await store.insert('sessions', { _id: hash(token), email, expiresAt: new Date(Date.now() + oneWeek) });
    res.cookie(cookieName, token, { ...cookie, maxAge: oneWeek });
    res.json({ email });
  }

  app.post('/api/auth/register', limitLogin, async (req, res) => {
    const { email, password } = credentialInputs(req.body);
    if (invite && (typeof req.body.invite !== 'string'
        || !timingSafeEqual(Buffer.from(hash(invite), 'hex'), Buffer.from(hash(req.body.invite), 'hex')))) {
      throw fail(403, 'Enter a valid invite code.');
    }
    const salt = randomBytes(16).toString('hex');
    const digest = (await deriveKey(password, salt, 64)).toString('hex');
    if (!await store.insert('users', { _id: email, salt, digest })) {
      throw fail(409, 'An account already uses this email.');
    }
    await startSession(email, res);
  });

  app.post('/api/auth/login', limitLogin, async (req, res) => {
    const { email, password } = credentialInputs(req.body);
    const user = await store.find('users', { _id: email });
    const actual = await deriveKey(password, user?.salt ?? '712aff9d29581316107efd07bcbacf2b', 64);
    const expected = Buffer.from(user?.digest ?? '00'.repeat(64), 'hex');
    if (!timingSafeEqual(actual, expected) || !user) throw fail(401, 'Incorrect email or password.');
    const oldToken = sessionToken(req);
    if (oldToken) await store.remove('sessions', { _id: hash(oldToken) });
    await startSession(email, res);
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = sessionToken(req);
    if (token) await store.remove('sessions', { _id: hash(token) });
    res.clearCookie(cookieName, cookie).sendStatus(204);
  });

  app.use('/api', async (req, _res, next) => {
    const token = sessionToken(req);
    const session = token && await store.find('sessions', { _id: hash(token) });
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      return next(fail(401, 'Sign in to access your workspace.'));
    }
    req.owner = session.email;
    next();
  });

  app.get('/api/auth/session', (req, res) => res.json({ email: req.owner }));

  function owned(req, state) {
    return { _id: req.params.id, owner: req.owner, ...(state && { state }) };
  }

  async function fileIn(req, state) {
    const file = await store.find('files', owned(req, state));
    if (!file) throw fail(404, 'File not found.');
    return file;
  }

  app.get('/api/files', async (req, res) => {
    const rows = await store.list('files', { owner: req.owner });
    const files = rows.filter((file) => file.state === 'ready' || file.state === 'deleting').map(publicFile);
    const activity = rows.flatMap((file) => file.events.map((event, index) => ({
      ...event, id: file._id + ':' + index,
    }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 70);
    res.json({ files, activity });
  });

  app.post('/api/files', async (req, res) => {
    const name = fileName(req.body?.name);
    const { size, mime } = req.body ?? {};
    if (!Number.isSafeInteger(size) || size < 1 || size > maxFileSize) {
      throw fail(400, 'Choose a file between 1 byte and 25 MB.');
    }
    if (typeof mime !== 'string' || !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,75}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,75}$/.test(mime)) {
      throw fail(400, 'The file type is invalid.');
    }
    const id = randomUUID();
    const file = {
      _id: id, key: 'cloud-files/' + id, owner: req.owner, name, size, mime,
      createdAt: new Date().toISOString(), expiresAt: Date.now() + 15 * 60_000,
      state: 'pending', events: [],
    };
    const upload = await storage.upload(file);
    await store.insert('files', file);
    res.status(201).json({ id, ...upload });
  });

  if (mode === 'local') {
    app.put('/api/files/:id/bytes', express.raw({ type: () => true, limit: maxFileSize }), async (req, res) => {
      const file = await fileIn(req, 'pending');
      if (file.expiresAt <= Date.now()) throw fail(410, 'This upload expired. Start a new one.');
      if (!Buffer.isBuffer(req.body) || req.body.length !== file.size || req.get('content-type') !== file.mime) {
        throw fail(400, 'The upload size or type does not match.');
      }
      try {
        await storage.put(file, req.body);
      } catch (error) {
        if (error.code === 'EEXIST') throw fail(409, 'This file was already uploaded.');
        throw error;
      }
      res.sendStatus(204);
    });
    app.get('/api/files/:id/bytes', async (req, res) => {
      const file = await fileIn(req, 'ready');
      const preview = req.query.disposition === 'preview';
      if (preview && !previewable(file.mime)) throw fail(415, 'Preview is unavailable for this type.');
      res.set({ 'Content-Type': preview ? file.mime : 'application/octet-stream',
        'Content-Disposition': contentDisposition(file, preview) });
      res.sendFile(storage.path(file), { cacheControl: false });
    });
  }

  app.post('/api/files/:id/complete', async (req, res) => {
    const file = await fileIn(req);
    if (file.state === 'ready') return res.json(publicFile(file));
    if (file.state !== 'pending' || file.expiresAt <= Date.now()) throw fail(409, 'This upload is no longer active.');
    const object = await storage.head(file);
    if (!object || object.size !== file.size || object.mime !== file.mime) {
      throw fail(409, 'The uploaded object could not be verified.');
    }
    const ready = await store.update('files', owned(req, 'pending'), { state: 'ready' }, logEvent('uploaded', file.name));
    res.json(publicFile(ready ?? await fileIn(req, 'ready')));
  });

  app.patch('/api/files/:id', async (req, res) => {
    const name = fileName(req.body?.name);
    const file = await fileIn(req, 'ready');
    if (file.name === name) return res.json(publicFile(file));
    const updated = await store.update('files', owned(req, 'ready'), { name }, logEvent('renamed', name));
    if (!updated) throw fail(409, 'The file changed. Refresh and try again.');
    res.json(publicFile(updated));
  });

  app.get('/api/files/:id/link', async (req, res) => {
    const file = await fileIn(req, 'ready');
    const preview = req.query.disposition === 'preview';
    if (preview && !previewable(file.mime)) throw fail(415, 'Preview is unavailable for this type.');
    const url = await storage.link(file, preview);
    if (!preview) await store.update('files', owned(req, 'ready'), {}, logEvent('download requested', file.name));
    res.json({ url });
  });

  app.delete('/api/files/:id', async (req, res) => {
    let file = await fileIn(req);
    if (file.state === 'deleted') return res.sendStatus(204);
    if (file.state === 'ready') {
      file = await store.update('files', owned(req, 'ready'), { state: 'deleting' }) ?? await fileIn(req);
    }
    if (file.state === 'deleted') return res.sendStatus(204);
    if (file.state !== 'deleting') throw fail(409, 'This file is still uploading.');
    await storage.remove(file);
    await store.update('files', owned(req, 'deleting'), { state: 'deleted' }, logEvent('deleted', file.name));
    res.sendStatus(204);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error('Cloud File Manager request error:', error.name);
    res.status(status).json({ error: status === 500 ? 'The request failed. Please try again.' : error.message });
  });
  return app;
}

export function configuredApp(env = process.env) {
  const mode = env.STORAGE_MODE || (env.VERCEL ? 'demo' : 'local');
  if (mode === 'demo') return createApp();
  if (mode === 'local' && !env.VERCEL) {
    const directory = resolve(env.DATA_DIR || '.data');
    return createApp({ store: localStore(directory), storage: diskStorage(directory), origin: env.APP_ORIGIN });
  }
  if (mode !== 'cloud' || !env.MONGODB_URI || !env.S3_BUCKET || !env.AWS_REGION || !env.APP_ORIGIN
      || !env.SIGNUP_INVITE || env.SIGNUP_INVITE.length < 12) {
    const app = express();
    app.get('/api/status', (_req, res) => res.status(503).json({ error: 'Cloud storage is awaiting server configuration.' }));
    app.use('/api', (_req, res) => res.sendStatus(503));
    return app;
  }
  return createApp({
    store: mongoStore(env.MONGODB_URI, env.MONGODB_DB || 'cloud_file_manager'),
    storage: s3Storage({ region: env.AWS_REGION, bucket: env.S3_BUCKET }),
    origin: new URL(env.APP_ORIGIN).origin, invite: env.SIGNUP_INVITE,
  });
}
