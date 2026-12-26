// Minimal key-value store on IndexedDB (survives app updates; not limited like localStorage).
import { within } from './core/within.js';

// iOS sometimes never answers when the database is opened; asking again usually helps.
const TRIES = 3;
const WAIT = 1200;

const openOnce = () =>
  new Promise((resolve, reject) => {
    const r = indexedDB.open('splitfriends', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

async function open() {
  for (let i = 1; ; i++) {
    try {
      return await within(openOnce(), WAIT);
    } catch (err) {
      if (i === TRIES) throw err;
    }
  }
}

let dbp;
const tx = async (mode, fn) => {
  const db = await (dbp ??= open());
  return new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    const req = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
};

// What is stored could not be read: it is not written over until the next start (it may hold changes not sent yet).
let unread = false;

export const db = {
  unread: () => unread,
  async get(k) {
    try {
      return await within(tx('readonly', (s) => s.get(k)), TRIES * WAIT + 500);
    } catch (err) {
      unread = true;
      throw err;
    }
  },
  set: async (k, v) => {
    if (unread) throw new Error('unread');
    return tx('readwrite', (s) => s.put(v, k));
  },
  async clear() {
    if (unread) dbp = undefined; // once more
    await within(tx('readwrite', (s) => s.clear()), TRIES * WAIT + 500);
    unread = false;
  },
};
