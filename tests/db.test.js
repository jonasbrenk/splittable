import test from 'node:test';
import assert from 'node:assert/strict';

// IndexedDB as iOS sometimes has it: opening never answers.
let opened = 0;
let answers = false;
const stored = { state: 'before' };
const request = (r, result) => (setTimeout(() => ((r.result = result), r.onsuccess?.())), r);
const database = {
  transaction() {
    const t = { objectStore: () => ({
      get: (k) => ({ result: stored[k] }),
      put: (v, k) => void (stored[k] = v),
      clear: () => void delete stored.state,
    }) };
    setTimeout(() => t.oncomplete());
    return t;
  },
};
globalThis.indexedDB = { open: () => (opened++, answers ? request({}, database) : {}) };
const { db } = await import('../public/js/db.js');

test('db: a storage that never answers is given up, and what it holds is not written over', async () => {
  await assert.rejects(db.get('state'));
  assert.equal(opened, 3);
  assert.equal(db.unread(), true);
  answers = true;
  await assert.rejects(db.set('state', 'new'));
  assert.equal(stored.state, 'before');
  await db.clear(); // signing out or in: it goes, and storing works again
  assert.equal(stored.state, undefined);
  await db.set('state', 'new');
  assert.equal(await db.get('state'), 'new');
});
