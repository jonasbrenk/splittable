// Runs the real Worker (src/) in node: Durable Objects on node:sqlite, so a broken route or import fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(s, c, next) {
      if (s === 'cloudflare:workers') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }') };
      return next(s, c);
    }`),
);

function storage() {
  const db = new DatabaseSync(':memory:');
  const cursor = (rows, written = 0) => ({
    toArray: () => rows,
    one: () => {
      if (rows.length !== 1) throw new Error('one');
      return rows[0];
    },
    rowsWritten: written,
  });
  return {
    sql: {
      exec(q, ...p) {
        if (!p.length && q.split(';').filter((x) => x.trim()).length > 1) {
          db.exec(q);
          return cursor([]);
        }
        const st = db.prepare(q);
        if (/^\s*(SELECT|PRAGMA)|RETURNING/i.test(q)) return cursor(st.all(...p).map((r) => ({ ...r })));
        return cursor([], Number(st.run(...p).changes));
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const r = fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

async function worker() {
  const { default: w, Accounts, Group } = await import('../src/index.js');
  const env = { EMAIL_KEY: 'test' };
  const ns = (Cls) => {
    const all = new Map();
    return { idFromName: (n) => n, get: (id) => all.get(id) ?? all.set(id, new Cls({ storage: storage() }, env)).get(id) };
  };
  env.ACCOUNTS = ns(Accounts);
  env.GROUPS = ns(Group);
  let cookie = '';
  return async (method, path, body) => {
    const headers = { origin: 'https://app.test', host: 'app.test', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
    const res = await w.fetch(new Request(`https://app.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('worker: register, create a group, save an entry, invite link, account name in the group', async () => {
  const call = await worker();
  assert.equal((await call('POST', '/api/auth/register', { name: 'Jonas', email: 'j@x.de', password: 'tester-passwort' })).status, 200);
  const gid = 'grptest0001';
  const created = await call('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members: [{ id: 'meme000001', name: 'J' }, { id: 'other00001', name: 'L' }] }, meId: 'meme000001' });
  assert.equal(created.status, 200);
  assert.equal(created.data.group.members[0].name, 'Jonas');
  const at = new Date().toISOString();
  const input = { id: 'ex00000001', title: 'X', category: 'food', amount: 1000, currency: 'EUR', rate: 1, date: '2026-12-18', paidBy: 'meme000001', split: { mode: 'equal', values: { meme000001: 1, other00001: 1 } } };
  const ops = await call('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'op00000001', at, type: 'expense.save', ccy: 'EUR', input }] });
  assert.equal(ops.status, 200);
  assert.deepEqual(ops.data.rejected, []);
  assert.equal(ops.data.group.expenses.length, 1);
  const renamed = await call('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'op00000002', at, type: 'member.update', memberId: 'meme000001', patch: { name: 'Anders' } }] });
  assert.deepEqual(renamed.data.rejected, ['op00000002']);
  const invite = await call('POST', `/api/groups/${gid}/invite`);
  assert.equal(invite.status, 200);
  assert.match(invite.data.path, new RegExp(`^/einladung/${gid}\\.`));
  assert.equal((await call('PATCH', '/api/me', { name: 'Jonas B' })).status, 200);
  assert.equal((await call('GET', `/api/groups/${gid}`)).data.group.members[0].name, 'Jonas B');
});

test('worker: entry of today before its table is out, currency changes back and forth: nothing drifts', async () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const [yesterday, today] = [day(-1), day(0)];
  const published = { [yesterday]: { pen: 4, eur: 1 } }; // today's not out yet
  const saved = { caches: globalThis.caches, fetch: globalThis.fetch };
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async (url) => {
    const m = String(url).match(/@([\w-]+)\/|\/\/([\w-]+)\.currency-api/);
    const want = m?.[1] ?? m?.[2];
    const d = want === 'latest' ? Object.keys(published).sort().at(-1) : want;
    return published[d] ? new Response(JSON.stringify({ date: d, eur: published[d] })) : new Response('{}', { status: 404 });
  };
  try {
    const call = await worker();
    await call('POST', '/api/auth/register', { name: 'Jonas', email: 'k@x.de', password: 'tester-passwort' });
    const gid = 'grptest0002';
    const members = [{ id: 'meme000001', name: 'J' }, { id: 'other00001', name: 'L' }];
    await call('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members }, meId: 'meme000001' });
    const at = new Date().toISOString();
    const split = { mode: 'equal', values: { meme000001: 1, other00001: 1 } };
    const entry = (n, input) => ({ id: `op0000000${n}`, at, type: 'expense.save', ccy: 'EUR', input: { id: `ex0000000${n}`, title: 'X', category: 'food', date: today, paidBy: 'meme000001', split, ...input } });
    let r = await call('POST', `/api/groups/${gid}/ops`, {
      ops: [
        entry(1, { amount: 10000, currency: 'PEN', rate: 0.25, rateDate: yesterday }), // as booked by the app
        entry(2, { amount: 10000, currency: 'PEN', rate: 0.5, rateDate: yesterday }), // a made-up rate
        entry(3, { amount: 3000, currency: 'EUR', rate: 1 }),
      ],
    });
    assert.deepEqual(r.data.rejected, []);
    const [e1, e2] = r.data.group.expenses;
    assert.deepEqual([e1.rate, e1.rateDate, e1.base], [0.25, yesterday, 2500]);
    assert.deepEqual([e2.rate, e2.rateDate, e2.base], [0.25, yesterday, 2500]); // replaced by the table's
    const balances = (g) => JSON.stringify(g.expenses.map((e) => [e.base, e.shares]));
    const inEur = balances(r.data.group);
    const change = async (n, from, to) => {
      const { ratesNeeded } = await import('../public/js/core/rebase.js');
      const g = (await call('GET', `/api/groups/${gid}`)).data.group;
      // As the app sends them (ratesFor); the server puts in its own.
      const rates = Object.fromEntries(Object.entries(ratesNeeded(g, to)).map(([d, list]) => [d, Object.fromEntries(list.map((c) => [c, 1]))]));
      const res = await call('POST', `/api/groups/${gid}/ops`, { ops: [{ id: `opcur0000${n}`, at, type: 'group.currency', from, to, rates }] });
      assert.deepEqual(res.data.rejected, []);
      return res.data.group;
    };
    const inPen = balances(await change(1, 'EUR', 'PEN'));
    published[today] = { pen: 5, eur: 1 }; // today's table comes out, with another rate
    assert.equal(balances(await change(2, 'PEN', 'EUR')), inEur);
    assert.equal(balances(await change(3, 'EUR', 'PEN')), inPen);
    assert.equal(balances(await change(4, 'PEN', 'EUR')), inEur);
  } finally {
    Object.assign(globalThis, saved);
  }
});
