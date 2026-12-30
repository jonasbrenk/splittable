// The app's state (public/js/store.js) against a pretend server: what is sent, kept and dropped.
import test from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map(); // localStorage
globalThis.localStorage = new Proxy(
  { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) },
  { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) },
);
globalThis.document = { visibilityState: 'hidden', addEventListener() {} };
const on = {};
globalThis.addEventListener = (type, fn) => (on[type] = fn);
globalThis.location = { origin: 'https://app.test' };
globalThis.caches = { delete: async () => {} };
globalThis.setInterval = () => 0; // no regular sync, which would keep the test running

const net = { online: true, session: false, group: null, sent: [], sizes: [], log: [], ops: null };
globalThis.fetch = async (url, o) => {
  if (!net.online) throw new TypeError('offline');
  const path = url.replace('/api', '');
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
  const user = { id: 'u1', name: 'Anna' };
  net.log.push(`${o.method} ${path}`);
  if (path === '/auth/login') return (net.session = true), json({ user });
  if (path === '/auth/logout') return (net.session = false), json({ ok: true });
  if (!net.session) return json({ error: 'x' }, 401);
  if (path === '/me') return json({ user });
  if (path === '/groups' && o.method === 'POST') {
    const b = JSON.parse(o.body);
    net.group = { ...b.group, simplify: true, members: b.group.members.map((m) => ({ ...m, archived: false })), expenses: [], log: [], me: b.meId, version: 1 };
    return json({ group: net.group });
  }
  if (path.endsWith('/ops')) {
    const status = net.ops?.();
    if (status) return json({ error: 'x' }, status);
    const { ops } = JSON.parse(o.body);
    net.sizes.push(o.body.length);
    net.sent.push(ops.map((x) => x.id));
    net.group = { ...net.group, version: net.group.version + 1 };
    return json({ group: net.group, rejected: [] });
  }
  if (path === '/groups') return json({ groups: net.group ? [{ id: net.group.id, version: net.group.version }] : [] });
  return json({ invitations: [] });
};

const { store } = await import('../public/js/store.js');
const expense = (g, photo = null) => ({ title: 'E', category: 'food', amount: 100, currency: 'EUR', date: '2026-12-18', paidBy: g.me, split: { mode: 'equal', values: { [g.me]: 1 } }, photo });

test('store: what was entered offline is sent in parts, in order, nothing lost', async () => {
  await store.login('a@x.de', 'pw');
  const g = store.createGroup({ name: 'G', emoji: 'x', color: 'ocean', photo: null, currency: 'EUR', others: [] });
  await store.sent(g.id);
  net.online = false;
  for (let i = 0; i < 150; i++) store.saveExpense(g.id, expense(g));
  const photo = `data:image/jpeg;base64,${'A'.repeat(1_500_000)}`;
  for (let i = 0; i < 6; i++) store.saveExpense(g.id, expense(g, photo)); // 9 MB
  await store.sync();
  assert.equal(store.pending(), 156);
  net.online = true;
  // Put off by the server: all kept.
  for (const status of [503, 429, 403]) {
    net.ops = () => status;
    await store.sync();
    assert.equal(store.pending(), 156, String(status));
    assert.equal(store.unsaved(), true);
  }
  net.ops = null;
  await store.sync();
  assert.equal(store.pending(), 0);
  assert.equal(new Set(net.sent.flat()).size, 156);
  assert.equal(net.sent.flat().length, 156);
  assert.ok(net.sent.every((x) => x.length <= 100));
  assert.ok(net.sizes.every((n) => n < 8_000_000));
});

test('store: signing out offline ends the session once there is a connection, never a new one', async () => {
  net.online = false;
  await store.logout();
  assert.equal(store.user(), null);
  await store.init(); // restarted, still offline
  assert.equal(store.user(), null);
  assert.equal(net.session, true);
  net.online = true;
  await store.init(); // restarted with a connection
  assert.equal(net.session, false);
  assert.equal(store.user(), null);
  assert.ok(!kept.has('sf-logout'));

  await store.login('a@x.de', 'pw');
  net.online = false;
  await store.logout();
  net.online = true;
  net.log.length = 0;
  on.online(); // back online, and signed in again at the same moment
  await store.login('a@x.de', 'pw');
  assert.deepEqual(net.log.slice(0, 2), ['POST /auth/logout', 'POST /auth/login']);
  on.online();
  await store.sync();
  assert.equal(net.session, true);
  assert.equal(store.user().name, 'Anna');
});

test('store: offline only when the server cannot be reached; what waits is marked, with the time of the last sync', async () => {
  document.visibilityState = 'visible';
  net.online = true;
  await store.login('a@x.de', 'pw');
  const g = store.groups()[0] ?? store.createGroup({ name: 'G', emoji: 'x', color: 'ocean', photo: null, currency: 'EUR', others: [] });
  await store.sent(g.id);
  await store.sync();
  assert.equal(store.online(), true);
  const at = store.syncedAt();
  assert.ok(Date.now() - Date.parse(at) < 5000);
  // One request cut off: asked once more, not offline.
  const real = globalThis.fetch;
  let cut = 1;
  globalThis.fetch = (...a) => (cut-- > 0 ? Promise.reject(new TypeError('cut')) : real(...a));
  await store.sync();
  assert.equal(store.online(), true);
  globalThis.fetch = real;
  const kept = store.syncedAt();
  net.online = false;
  store.saveExpense(g.id, expense(g));
  await store.sync();
  assert.equal(store.online(), false);
  assert.equal(store.syncedAt(), kept);
  assert.equal(store.waiting(g.id).size, 1);
  assert.equal(store.waiting().size, 1);
  let told = 0;
  store.onSynced(() => told++);
  const [id] = store.waiting(g.id);
  net.online = true;
  await store.sync();
  assert.equal(store.online(), true);
  assert.equal(store.waiting(g.id).size, 0);
  assert.equal(told, 1);
  assert.ok(store.backFor() !== null && store.sentFor(id) !== null);
  store.saveExpense(g.id, expense(g)); // sent right away: nothing to tell
  await store.sent(g.id);
  assert.equal(told, 1);
  // A dead connection: requests never answer.
  globalThis.fetch = (u, o) => new Promise((_, no) => o.signal?.addEventListener('abort', () => no(new TypeError('abort'))));
  store.sync();
  await new Promise((r) => setTimeout(r, 8500));
  assert.equal(store.online(), false);
  globalThis.fetch = real;
  document.visibilityState = 'hidden';
});
