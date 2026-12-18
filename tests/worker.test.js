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
  const env = { EMAIL_KEY: 'test', ASSETS: { fetch: () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) } };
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
  // shared pages are served (link previews are filled in by HTMLRewriter on Cloudflare)
  assert.equal((await call('GET', '/')).status, 200);
  assert.equal((await call('GET', `/einladung/${gid}.abcdefghijklmnop`)).status, 200);
});
