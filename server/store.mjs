import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';

const collections = ['users', 'sessions', 'files'];
const matches = (row, filter) => Object.entries(filter).every(([key, value]) => row[key] === value);

export function localStore(directory) {
  const location = join(directory, 'metadata.json');
  const ready = mkdir(directory, { recursive: true }).then(async () => {
    try {
      return JSON.parse(await readFile(location, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return Object.fromEntries(collections.map((name) => [name, []]));
    }
  });
  let queue = ready.then(() => undefined);

  function write(operation) {
    const result = queue.then(async () => {
      const data = await ready;
      const next = structuredClone(data);
      const value = operation(next);
      if (value === null) return null;
      await writeFile(location + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(location + '.tmp', location);
      Object.assign(data, next);
      return structuredClone(value);
    });
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    async find(name, filter) {
      await queue;
      return structuredClone((await ready)[name].find((row) => matches(row, filter)) ?? null);
    },
    async list(name, filter) {
      await queue;
      const rows = (await ready)[name].filter((row) => matches(row, filter));
      return structuredClone(rows.reverse().slice(0, 250));
    },
    insert(name, record) {
      return write((data) => {
        if (data[name].some((row) => row._id === record._id)) return null;
        data[name].push(record);
        return record;
      });
    },
    update(name, filter, fields, event) {
      return write((data) => {
        const row = data[name].find((item) => matches(item, filter));
        if (!row) return null;
        Object.assign(row, fields);
        if (event) row.events = [...row.events, event].slice(-20);
        return row;
      });
    },
    remove(name, filter) {
      return write((data) => {
        const i = data[name].findIndex((row) => matches(row, filter));
        return i === -1 ? null : data[name].splice(i, 1)[0];
      });
    },
  };
}

export function mongoStore(uri, database) {
  const client = new MongoClient(uri, { maxPoolSize: 5, serverSelectionTimeoutMS: 8000 });
  let connection;

  async function collection(name) {
    connection ??= client.connect().then(async () => {
      const db = client.db(database);
      await Promise.all([
        db.collection('files').createIndex({ owner: 1, createdAt: -1 }),
        db.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      ]);
      return db;
    }).catch((error) => {
      connection = undefined;
      throw error;
    });
    return (await connection).collection(name);
  }

  return {
    async find(name, filter) {
      return (await collection(name)).findOne(filter);
    },
    async list(name, filter) {
      return (await collection(name)).find(filter).sort({ createdAt: -1 }).limit(250).toArray();
    },
    async insert(name, record) {
      try {
        await (await collection(name)).insertOne(record);
        return record;
      } catch (error) {
        if (error.code === 11000) return null;
        throw error;
      }
    },
    async update(name, filter, fields, event) {
      const changes = {};
      if (Object.keys(fields).length) changes.$set = fields;
      if (event) changes.$push = { events: { $each: [event], $slice: -20 } };
      return (await collection(name)).findOneAndUpdate(filter, changes, { returnDocument: 'after' });
    },
    async remove(name, filter) {
      return (await collection(name)).findOneAndDelete(filter);
    },
  };
}
