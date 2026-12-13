export const limit = 25 * 1024 * 1024;

export async function api(path, options = {}) {
  const response = await fetch('/api' + path, {
    ...options, headers: { ...(options.body && { 'Content-Type': 'application/json' }), ...options.headers },
    ...(options.body && { body: JSON.stringify(options.body) }),
  });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(body.error || 'The server could not complete the request.'), { status: response.status });
  }
  return body;
}

export function fileType(file) {
  if (file.mime.startsWith('image/')) return 'Image';
  if (/^(text\/|application\/(json|pdf|msword|vnd\.))/.test(file.mime)) return 'Document';
  return 'Other';
}

export function canPreview(file) {
  return /^image\/(png|jpe?g|gif|webp|avif)$/.test(file.mime)
    || ['text/plain', 'text/csv', 'application/json'].includes(file.mime);
}

export function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

function putFile(url, headers, file, progress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.timeout = 300_000;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round(100 * event.loaded / event.total));
    };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve()
      : reject(new Error('The storage service rejected the upload.'));
    xhr.onerror = () => reject(new Error('Could not reach storage. Check your connection and retry.'));
    xhr.ontimeout = () => reject(new Error('The upload timed out. Try again.'));
    xhr.onabort = () => reject(new Error('The upload was interrupted.'));
    xhr.send(file);
  });
}

export const serverFiles = {
  list: () => api('/files'),
  async upload(file, progress) {
    const intent = await api('/files', { method: 'POST', body: {
      name: file.name, size: file.size, mime: file.type || 'application/octet-stream',
    } });
    await putFile(intent.url, intent.headers, file, progress);
    return api('/files/' + intent.id + '/complete', { method: 'POST' });
  },
  rename: (id, name) => api('/files/' + id, { method: 'PATCH', body: { name } }),
  remove: (id) => api('/files/' + id, { method: 'DELETE' }),
  link: (file, disposition) => api('/files/' + file.id + '/link?disposition=' + disposition),
};

const request = (operation) => new Promise((resolve, reject) => {
  operation.onsuccess = () => resolve(operation.result);
  operation.onerror = () => reject(operation.error);
});
const completed = (transaction) => new Promise((resolve, reject) => {
  transaction.oncomplete = resolve;
  transaction.onabort = () => reject(transaction.error);
  transaction.onerror = () => reject(transaction.error);
});

let database;
async function browserDB() {
  if (!database) {
    const opening = indexedDB.open('cloud-file-manager-demo', 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore('files', { keyPath: 'id' });
      opening.result.createObjectStore('activity', { keyPath: 'id' });
      opening.result.createObjectStore('settings');
    };
    database = request(opening).catch((error) => { database = undefined; throw error; });
  }
  return database;
}

function browserEvent(kind, name, at = new Date().toISOString()) {
  return { id: crypto.randomUUID(), kind, name, at };
}

function browserFile(blob, name, createdAt = new Date().toISOString()) {
  return {
    id: crypto.randomUUID(), name, size: blob.size, mime: blob.type || 'application/octet-stream',
    createdAt, state: 'ready', blob,
  };
}

async function seedDemo(db) {
  const tx = db.transaction(['files', 'activity', 'settings'], 'readwrite');
  const done = completed(tx);
  const settings = tx.objectStore('settings');
  if (!await request(settings.get('seeded'))) {
    const samples = [
      ['Start here.txt', 'text/plain', 'Welcome to Cloud File Manager!\n\nThis workspace stays in your browser. Try uploading a sample file, renaming it, or viewing its activity.\n'],
      ['Project checklist.txt', 'text/plain', 'Cloud File Manager\n\n1. Upload a file\n2. Preview or download it\n3. Check the Activity page\n'],
      ['Sample inventory.csv', 'text/csv', 'Item,Quantity,Location\nNotebook,12,Office\nUSB drive,8,Storage\nCable,16,Office\n'],
      ['Workspace notes.json', 'application/json', '{\n  "workspace": "Demo",\n  "storage": "Local browser",\n  "example": true\n}\n'],
    ];
    const activity = tx.objectStore('activity');
    const files = tx.objectStore('files');
    samples.forEach(([name, type, content], i) => {
      const at = new Date(Date.now() - i * 28_800_000).toISOString();
      files.put(browserFile(new Blob([content], { type }), name, at));
      activity.put(browserEvent('uploaded', name, at));
    });
    settings.put(true, 'seeded');
  }
  await done;
}

async function demoChange(operation) {
  const db = await browserDB();
  const tx = db.transaction(['files', 'activity'], 'readwrite');
  const done = completed(tx);
  try {
    const result = await operation(tx.objectStore('files'), tx.objectStore('activity'));
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* The transaction already finished. */ }
    await done.catch(() => {});
    throw error;
  }
}

async function demoFile(store, id) {
  const file = await request(store.get(id));
  if (!file) throw new Error('The file is no longer in your browser.');
  return file;
}

export const demoFiles = {
  async list() {
    const db = await browserDB();
    await seedDemo(db);
    const tx = db.transaction(['files', 'activity'], 'readonly');
    const [files, activity] = await Promise.all([
      request(tx.objectStore('files').getAll()), request(tx.objectStore('activity').getAll()),
    ]);
    return {
      files: files.map(({ blob, ...info }) => info),
      activity: activity.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 70),
    };
  },
  upload(file, progress) {
    return demoChange(async (files, activity) => {
      const entry = browserFile(file, file.name);
      await Promise.all([request(files.put(entry)), request(activity.put(browserEvent('uploaded', entry.name)))]);
      progress(100);
    });
  },
  rename(id, name) {
    return demoChange(async (files, activity) => {
      const file = await demoFile(files, id);
      await Promise.all([request(files.put({ ...file, name })), request(activity.put(browserEvent('renamed', name)))]);
    });
  },
  remove(id) {
    return demoChange(async (files, activity) => {
      const file = await demoFile(files, id);
      await Promise.all([request(files.delete(id)), request(activity.put(browserEvent('deleted', file.name)))]);
    });
  },
  link(file, disposition) {
    return demoChange(async (files, activity) => {
      const stored = await demoFile(files, file.id);
      if (disposition === 'download') await request(activity.put(browserEvent('download requested', file.name)));
      return { url: URL.createObjectURL(stored.blob), revoke: true };
    });
  },
};
