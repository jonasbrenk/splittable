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
    async deleteAll() {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) db.exec(`DROP TABLE "${name}"`);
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

/** A signed-out client of a fresh Worker, or (with `other`) a second client of the same one. `call.settled()` waits
 * for the work done after a response (ctx.waitUntil, e.g. push). */
async function worker(other = null) {
  const { default: w, Accounts, Group } = await import('../src/index.js');
  let env = other?.env;
  if (!env) {
    env = { EMAIL_KEY: 'test', EMAIL_INVITES: true };
    const ns = (Cls) => {
      const all = new Map();
      return { all, idFromName: (n) => n, get: (id) => all.get(id) ?? all.set(id, new Cls({ storage: storage() }, env)).get(id) };
    };
    env.ACCOUNTS = ns(Accounts);
    env.GROUPS = ns(Group);
  }
  const later = [];
  let cookie = '';
  const call = async (method, path, body, extra = {}) => {
    const headers = { origin: 'https://app.test', host: 'app.test', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...extra };
    const res = await w.fetch(new Request(`https://app.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: (p) => later.push(p) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  call.env = env;
  call.settled = () => Promise.all(later.splice(0));
  return call;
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

test('worker: payment details reach the group; push to the members concerned, not when muted, ended ones dropped', async () => {
  const { b64url, unb64url } = await import('../src/push.js');
  const a = await worker();
  const b = await worker(a);
  await a('POST', '/api/auth/register', { name: 'Jonas', email: 'a@x.de', password: 'tester-passwort' });
  await b('POST', '/api/auth/register', { name: 'Luis', email: 'b@x.de', password: 'tester-passwort' });
  const gid = 'grptest0003';
  const members = [{ id: 'meme000001', name: 'J' }, { id: 'luis000001', name: 'L' }, { id: 'chav000001', name: 'C' }];
  await a('POST', '/api/groups', { group: { id: gid, name: 'Trip', emoji: 'x', color: 'ocean', currency: 'EUR', members }, meId: 'meme000001' });
  const link = (await a('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  assert.equal((await b('POST', `/api/join/${link}`, { memberId: 'luis000001' })).status, 200);

  // Payment details: checked, normalised, shown on the member in the group.
  assert.equal((await b('PATCH', '/api/me', { iban: 'DE89 3704 0044 0532 0130 01' })).status, 400);
  const me = await b('PATCH', '/api/me', { paypal: 'https://paypal.me/LuisW/', iban: 'de89 3704 0044 0532 0130 00' });
  assert.deepEqual([me.data.user.paypal, me.data.user.iban, me.data.user.name], ['LuisW', 'DE89370400440532013000', 'Luis']);
  let g = (await a('GET', `/api/groups/${gid}`)).data.group;
  assert.deepEqual(g.members.find((m) => m.id === 'luis000001').pay, { paypal: 'LuisW', iban: 'DE89370400440532013000' });
  await b('PATCH', '/api/me', { paypal: '' });
  g = (await a('GET', `/api/groups/${gid}`)).data.group;
  assert.deepEqual(g.members.find((m) => m.id === 'luis000001').pay, { iban: 'DE89370400440532013000' });

  // Live: only as a WebSocket, only for members.
  assert.equal((await a('GET', `/api/groups/${gid}/live`)).status, 426);
  const c = await worker(a);
  await c('POST', '/api/auth/register', { name: 'Chavez', email: 'c@x.de', password: 'tester-passwort' });
  assert.equal((await c('GET', `/api/groups/${gid}/push`)).status, 404);
  assert.equal((await c('PUT', `/api/groups/${gid}/push`, { muted: true })).status, 404);

  // Jonas allows push on a device.
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const key = (await a('GET', '/api/push/key')).data.key;
  assert.equal(unb64url(key).length, 65);
  const endpoint = 'https://web.push.apple.com/device-a';
  assert.equal((await a('POST', '/api/push', { endpoint: 'https://evil.test/x', keys: { p256dh: b64url(uaPublic), auth: b64url(authSecret) } })).status, 400);
  assert.equal((await a('POST', '/api/push', { endpoint, keys: { p256dh: b64url(uaPublic), auth: b64url(authSecret) } })).status, 200);

  const sent = [];
  let reply = 201;
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), init });
    return new Response(null, { status: reply });
  };
  // As the device would: decrypt with its own key (RFC 8291, receiving side).
  const open = async (bytes) => {
    const salt = bytes.slice(0, 16);
    const asPublic = bytes.slice(21, 21 + bytes[20]);
    const as = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as }, ua.privateKey, 256));
    const hk = async (s, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
    const te = new TextEncoder();
    const ikm = await hk(authSecret, secret, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
    const cek = await crypto.subtle.importKey('raw', await hk(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
    const nonce = await hk(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, cek, bytes.slice(21 + bytes[20])));
    return JSON.parse(new TextDecoder().decode(plain.slice(0, plain.lastIndexOf(2))));
  };
  const at = new Date().toISOString();
  let n = 0;
  const expense = (values) => ({ id: `opx${String(++n).padStart(7, '0')}`, at, type: 'expense.save', ccy: 'EUR', input: { id: `exx${String(n).padStart(7, '0')}`, title: 'Abendessen', category: 'food', amount: 4800, currency: 'EUR', rate: 1, date: '2026-12-20', paidBy: 'luis000001', split: { mode: 'equal', values } } });
  try {
    // Luis adds an expense that concerns Jonas: one push, readable only by the device.
    await b('POST', `/api/groups/${gid}/ops`, { ops: [expense({ meme000001: 1, luis000001: 1 })] });
    await b.settled();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, endpoint);
    assert.match(sent[0].init.headers.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    assert.equal(sent[0].init.headers['content-encoding'], 'aes128gcm');
    assert.deepEqual(await open(sent[0].init.body), { title: 'Trip', body: 'Luis hat „Abendessen“ hinzugefügt · 48,00\u00a0€', url: `/g/${gid}`, tag: 'e-exx0000001' });
    // Not concerning Jonas: nothing.
    await b('POST', `/api/groups/${gid}/ops`, { ops: [expense({ luis000001: 1, chav000001: 1 })] });
    await b.settled();
    assert.equal(sent.length, 1);
    // A payment to Jonas, entered by Luis.
    await b('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'oppay00001', at, type: 'payment.add', ccy: 'EUR', input: { id: 'papay00001', from: 'luis000001', to: 'meme000001', amount: 2000, currency: 'EUR', date: '2026-12-21' } }] });
    await b.settled();
    assert.equal((await open(sent[1].init.body)).body, 'Luis hat dir 20,00\u00a0€ gezahlt');
    // Muted: nothing; unmuted again: the push service says the subscription ended, so it is dropped.
    assert.deepEqual((await a('PUT', `/api/groups/${gid}/push`, { muted: true })).data.user.muted, [gid]);
    await b('POST', `/api/groups/${gid}/ops`, { ops: [expense({ meme000001: 1, luis000001: 1 })] });
    await b.settled();
    assert.equal(sent.length, 2);
    await a('PUT', `/api/groups/${gid}/push`, { muted: false });
    reply = 410;
    await b('POST', `/api/groups/${gid}/ops`, { ops: [expense({ meme000001: 1, luis000001: 1 })] });
    await b.settled();
    assert.equal(sent.length, 3);
    reply = 201;
    await b('POST', `/api/groups/${gid}/ops`, { ops: [expense({ meme000001: 1, luis000001: 1 })] });
    await b.settled();
    assert.equal(sent.length, 3);
    // Invited by e-mail with an account: told right away.
    await b('POST', '/api/push', { endpoint: 'https://web.push.apple.com/device-b', keys: { p256dh: b64url(uaPublic), auth: b64url(authSecret) } });
    const gid2 = 'grptest0004';
    await a('POST', '/api/groups', { group: { id: gid2, name: 'WG', emoji: 'x', color: 'ocean', currency: 'EUR', members: [{ id: 'meme000002', name: 'J' }] }, meId: 'meme000002' });
    await a('POST', `/api/groups/${gid2}/invite-email`, { email: 'b@x.de' });
    await a.settled();
    assert.equal(sent.at(-1).url, 'https://web.push.apple.com/device-b');
    assert.deepEqual(await open(sent.at(-1).init.body), { title: 'WG', body: 'Jonas lädt dich in die Gruppe ein', url: '/', tag: `i-${gid2}` });
  } finally {
    globalThis.fetch = saved;
  }
});

test('worker: a removed member loses the group (and payment details) until invited again', async () => {
  const a = await worker();
  const b = await worker(a);
  await a('POST', '/api/auth/register', { name: 'Jonas', email: 'a@x.de', password: 'tester-passwort' });
  await b('POST', '/api/auth/register', { name: 'Luis', email: 'b@x.de', password: 'tester-passwort' });
  const gid = 'grptest0005';
  await a('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members: [{ id: 'meme000001', name: 'J' }, { id: 'luis000001', name: 'L' }] }, meId: 'meme000001' });
  await a('PATCH', '/api/me', { iban: 'DE89370400440532013000' });
  await b('PATCH', '/api/me', { paypal: 'LuisW' });
  const link = (await a('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  await b('POST', `/api/join/${link}`, { memberId: 'luis000001' });
  const at = new Date().toISOString();
  const archive = (id, archived) => a('POST', `/api/groups/${gid}/ops`, { ops: [{ id, at, type: 'member.update', memberId: 'luis000001', patch: { archived } }] });

  assert.deepEqual((await archive('oparch0001', true)).data.rejected, []);
  // Luis: nothing any more.
  assert.equal((await b('GET', `/api/groups/${gid}`)).status, 404);
  assert.deepEqual((await b('GET', '/api/groups')).data.groups, []);
  assert.equal((await b('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'opluis0001', at, type: 'group.update', patch: { name: 'X' } }] })).status, 404);
  assert.equal((await b('PUT', `/api/groups/${gid}/push`, { muted: true })).status, 404);
  // The group no longer shows his payment details.
  const g = (await a('GET', `/api/groups/${gid}`)).data.group;
  assert.equal(g.members.find((m) => m.id === 'luis000001').pay, undefined);
  // The link he knows no longer works; invited again by the new one: back, as the same member.
  assert.equal((await b('GET', `/api/join/${link}`)).status, 404);
  assert.equal((await b('POST', `/api/join/${link}`, {})).status, 404);
  assert.equal(g.inviteNo, 1);
  const fresh = (await a('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  assert.notEqual(fresh, link);
  const back = await b('POST', `/api/join/${fresh}`, {});
  assert.equal(back.status, 200);
  assert.equal(back.data.group.me, 'luis000001');
  assert.equal((await b('GET', `/api/groups/${gid}`)).data.group.members.find((m) => m.id === 'meme000001').pay.iban, 'DE89370400440532013000');
  assert.deepEqual((await b('GET', '/api/groups')).data.groups.map((x) => x.id), [gid]);
  // Removed again: a member cannot just put him back.
  await archive('oparch0002', true);
  assert.deepEqual((await b('GET', '/api/groups')).data.groups, []);
  assert.deepEqual((await archive('oparch0003', false)).data.rejected, ['oparch0003']);
  assert.equal((await b('GET', `/api/groups/${gid}`)).status, 404);
});

test('worker: only who made the group deletes it; the others leave (settled), the maker cannot be removed', async () => {
  const a = await worker();
  const b = await worker(a);
  await a('POST', '/api/auth/register', { name: 'Jonas', email: 'a@x.de', password: 'tester-passwort' });
  await b('POST', '/api/auth/register', { name: 'Luis', email: 'b@x.de', password: 'tester-passwort' });
  const gid = 'grptest0006';
  await a('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members: [{ id: 'meme000001', name: 'J' }, { id: 'luis000001', name: 'L' }] }, meId: 'meme000001' });
  const link = (await a('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  const joined = await b('POST', `/api/join/${link}`, { memberId: 'luis000001' });
  assert.equal(joined.data.group.owner, 'meme000001');
  const at = new Date().toISOString();

  assert.equal((await b('DELETE', `/api/groups/${gid}`)).status, 403);
  assert.equal((await a('POST', `/api/groups/${gid}/leave`)).status, 409);
  const r = await b('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'oparch0101', at, type: 'member.update', memberId: 'meme000001', patch: { archived: true } }] });
  assert.deepEqual(r.data.rejected.map((x) => x.id ?? x), ['oparch0101']);

  // Not settled: Luis cannot leave yet.
  await a('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'oppay00101', at, type: 'payment.add', ccy: 'EUR', input: { id: 'papay00101', from: 'meme000001', to: 'luis000001', amount: 500, currency: 'EUR', date: '2026-12-20' } }] });
  const open = await b('POST', `/api/groups/${gid}/leave`);
  assert.deepEqual([open.status, open.data.error], [409, 'Erst ausgleichen']);
  await b('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'oppay00102', at, type: 'payment.add', ccy: 'EUR', input: { id: 'papay00102', from: 'luis000001', to: 'meme000001', amount: 500, currency: 'EUR', date: '2026-12-21' } }] });
  assert.equal((await b('POST', `/api/groups/${gid}/leave`)).status, 200);
  assert.deepEqual((await b('GET', '/api/groups')).data.groups, []);
  const g = (await a('GET', `/api/groups/${gid}`)).data.group;
  assert.equal(g.members.find((m) => m.id === 'luis000001').archived, true);
  assert.equal(g.expenses.length, 2); // his entries stay

  assert.equal((await a('DELETE', `/api/groups/${gid}`)).status, 200);
  assert.equal((await a('GET', `/api/groups/${gid}`)).status, 404);
});

test('worker: storage is freed: replaced photos and deleted groups at once, expired sessions', async () => {
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const call = await worker();
    await call('POST', '/api/auth/register', { name: 'Jonas', email: 'p@x.de', password: 'tester-passwort' });
    const gid = 'grpphoto01';
    const png = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');
    await call('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', photo: png, members: [{ id: 'meme000001', name: 'J' }] }, meId: 'meme000001' });
    const sql = call.env.GROUPS.get(gid).sql;
    const photos = () => sql.exec('SELECT id FROM photos').toArray().map((r) => r.id);
    const first = photos();
    let n = 0;
    const update = (patch) => call('POST', `/api/groups/${gid}/ops`, { ops: [{ id: `opphoto0${++n}`, at: new Date().toISOString(), type: 'group.update', patch }] });

    await update({ photo: png }); // replaced: the old one goes at once
    assert.equal(photos().length, 1);
    assert.ok(!photos().includes(first[0]));
    assert.ok((await call('GET', `/api/groups/${gid}`)).data.group.photo.endsWith(photos()[0]));
    // An app that was offline meanwhile sends the old link: no photo rather than a broken one.
    const stale = await update({ photo: `/api/groups/${gid}/photos/${first[0]}` });
    assert.equal(stale.data.group.photo, null);
    assert.equal(photos().length, 0);

    // Deleted: nothing of it is left, and later requests get a clean "not found".
    assert.equal((await call('DELETE', `/api/groups/${gid}`)).status, 200);
    for (const t of ['doc', 'links', 'ops', 'photos', 'invites']) assert.equal(sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n, 0, t);
    assert.equal((await call('GET', `/api/groups/${gid}`)).status, 404);

    // Sessions not used for a year go when someone signs in.
    const acc = call.env.ACCOUNTS.get('global').sql;
    const sessions = () => acc.exec('SELECT COUNT(*) AS n FROM sessions').one().n;
    const other = await worker(call);
    await other('POST', '/api/auth/login', { email: 'p@x.de', password: 'tester-passwort' });
    assert.equal(sessions(), 2);
    skew += 400 * 86_400_000;
    await other('POST', '/api/auth/login', { email: 'p@x.de', password: 'tester-passwort' });
    assert.equal(sessions(), 1);
  } finally {
    Date.now = realNow;
  }
});

test('worker: deleting the account: nothing of it is kept; groups only it used go, the others keep its entries', async () => {
  const a = await worker();
  await a('POST', '/api/auth/register', { name: 'Anna', email: 'a@x.de', password: 'tester-passwort' });
  await a('PATCH', '/api/me', { iban: 'DE89 3704 0044 0532 0130 00' });
  const b = await worker(a);
  await b('POST', '/api/auth/register', { name: 'Ben', email: 'b@x.de', password: 'tester-passwort' });
  const mk = (call, id, members, meId) => call('POST', '/api/groups', { group: { id, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members }, meId });
  await mk(a, 'grpshared1', [{ id: 'anna000001', name: 'A' }, { id: 'benb000001', name: 'B' }], 'anna000001');
  await mk(a, 'grpalone01', [{ id: 'anna000002', name: 'A' }, { id: 'nobody0001', name: 'X' }], 'anna000002');
  const path = (await a('POST', '/api/groups/grpshared1/invite')).data.path.split('/').pop();
  assert.equal((await b('POST', `/api/join/${path}`, { memberId: 'benb000001' })).status, 200);
  const at = new Date().toISOString();
  const input = { id: 'ex0000anna', title: 'X', category: 'food', amount: 1000, currency: 'EUR', rate: 1, date: '2026-12-18', paidBy: 'anna000001', split: { mode: 'equal', values: { anna000001: 1, benb000001: 1 } } };
  await a('POST', '/api/groups/grpshared1/ops', { ops: [{ id: 'opanna0001', at, type: 'expense.save', ccy: 'EUR', input }] });

  // A second device of Anna's is signed out by a new password.
  const a2 = await worker(a);
  await a2('POST', '/api/auth/login', { email: 'a@x.de', password: 'tester-passwort' });
  assert.equal((await a('POST', '/api/auth/password', { old: 'tester-passwort', password: 'neues-passwort' })).status, 200);
  assert.equal((await a2('GET', '/api/me')).status, 401);
  assert.equal((await a('GET', '/api/me')).status, 200);

  assert.equal((await a('DELETE', '/api/me', { password: 'falsch-falsch' })).status, 401);
  assert.equal((await a('DELETE', '/api/me', { password: 'neues-passwort' })).status, 200);
  assert.equal((await a('GET', '/api/me')).status, 401);
  assert.equal((await a('POST', '/api/auth/login', { email: 'a@x.de', password: 'neues-passwort' })).status, 401);

  const acc = a.env.ACCOUNTS.get('global').sql;
  const left = (t) => acc.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n;
  assert.equal(left('users'), 1, 'only Ben');
  assert.equal(left('user_pay'), 0);
  assert.equal(acc.exec("SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.name = 'Ben'").one().n, left('sessions'));
  assert.equal(left('memberships'), 1);

  // The group only Anna used is gone; the shared one keeps her entry under her name, without account or IBAN.
  assert.equal(a.env.GROUPS.get('grpalone01').sql.exec('SELECT COUNT(*) AS n FROM doc').one().n, 0);
  const g = (await b('GET', '/api/groups/grpshared1')).data.group;
  const anna = g.members.find((m) => m.id === 'anna000001');
  assert.equal(anna.name, 'Anna');
  assert.equal(anna.claimed, false);
  assert.equal(anna.pay, undefined);
  assert.equal(g.expenses.length, 1);
  assert.equal(g.owner, 'benb000001', 'Ben now made it (may delete it)');
});

/** Anna's group with Ben and Cem (each with an account; Ben has an IBAN). */
async function trio(gid) {
  const a = await worker();
  const b = await worker(a);
  const c = await worker(a);
  for (const [call, name] of [[a, 'Anna'], [b, 'Ben'], [c, 'Cem']]) await call('POST', '/api/auth/register', { name, email: `${name.toLowerCase()}@x.de`, password: 'tester-passwort' });
  await b('PATCH', '/api/me', { iban: 'DE89370400440532013000' });
  const members = [{ id: 'anna000001', name: 'A' }, { id: 'benb000001', name: 'B' }, { id: 'cemc000001', name: 'C' }];
  await a('POST', '/api/groups', { group: { id: gid, name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', members }, meId: 'anna000001' });
  const newLink = async (call = a) => (await call('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  assert.equal((await b('POST', `/api/join/${await newLink()}`, { memberId: 'benb000001' })).status, 200);
  assert.equal((await c('POST', `/api/join/${await newLink()}`, { memberId: 'cemc000001' })).status, 200);
  const link = await newLink(); // open
  let n = 0;
  const archive = (call, memberId, archived = true) => call('POST', `/api/groups/${gid}/ops`, { ops: [{ id: `optrio00${++n}`, at: new Date().toISOString(), type: 'member.update', memberId, patch: { archived } }] });
  return { a, b, c, link, newLink, archive, sql: a.env.GROUPS.get(gid).sql, acc: a.env.ACCOUNTS.get('global').sql };
}
const gone = { password: 'tester-passwort' };

test('worker: open invitations by e-mail keep working when someone goes; open links end, also when someone leaves', async () => {
  const gid = 'grptrio001';
  const { a, b, c, link, newLink, archive } = await trio(gid);
  const d = await worker(a);
  await d('POST', '/api/auth/register', { name: 'Dora', email: 'dora@x.de', password: 'tester-passwort' });
  await a('POST', `/api/groups/${gid}/invite-email`, { email: 'dora@x.de' });
  await archive(a, 'benb000001');
  assert.equal((await b('POST', `/api/join/${link}`, {})).status, 404);
  const next = await newLink(c);
  assert.equal((await c('POST', `/api/groups/${gid}/leave`)).status, 200);
  assert.equal((await c('POST', `/api/join/${next}`, {})).status, 404);
  const [inv] = (await d('GET', '/api/invitations')).data.invitations;
  assert.equal((await d('POST', `/api/join/${inv.token}`, { name: 'Dora', newId: 'dora000001' })).status, 200);
  assert.equal((await b('GET', `/api/groups/${gid}`)).status, 404);
});

test('worker: a removed member never takes over the group, also not once back', async () => {
  const gid = 'grptrio002';
  const { a, b, c, archive } = await trio(gid);
  await archive(a, 'benb000001');
  assert.equal((await a('DELETE', '/api/me', gone)).status, 200);
  assert.equal((await c('GET', `/api/groups/${gid}`)).data.group.owner, 'cemc000001');
  const back = (await c('POST', `/api/groups/${gid}/invite`)).data.path.split('/').pop();
  assert.equal((await b('POST', `/api/join/${back}`, {})).status, 200);
  assert.equal((await b('GET', `/api/groups/${gid}`)).data.group.owner, 'cemc000001');
  assert.equal((await b('DELETE', `/api/groups/${gid}`)).status, 403);
  assert.equal((await c('DELETE', `/api/groups/${gid}`)).status, 200);
});

test('worker: leaving or being removed drops the payment details; deleting the account clears former groups too', async () => {
  const gid = 'grptrio003';
  const { a, b, c, archive, sql, acc } = await trio(gid);
  const doc = () => sql.exec('SELECT json FROM doc').toArray()[0]?.json;
  const links = () => sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id);
  assert.ok(doc().includes('DE89370400440532013000'));
  assert.equal((await b('POST', `/api/groups/${gid}/leave`)).status, 200);
  assert.ok(!doc().includes('DE89370400440532013000'));
  assert.equal((await b('DELETE', '/api/me', gone)).status, 200);
  assert.deepEqual(links(), ['anna000001', 'cemc000001']);
  assert.equal(acc.exec('SELECT COUNT(*) AS n FROM former').one().n, 0);
  // Only a removed account is left: the group goes.
  await archive(a, 'cemc000001');
  assert.equal((await a('DELETE', '/api/me', gone)).status, 200);
  assert.equal(doc(), undefined);
  assert.equal(acc.exec('SELECT COUNT(*) AS n FROM former').one().n, 0);
  assert.equal((await c('GET', '/api/groups')).status, 200);
});

test('worker: a group stored by an older version is put right once', async () => {
  const gid = 'grptrio004';
  const { a, b, c, link, sql, acc } = await trio(gid);
  // As 1.5.0 left it: Ben and Cem removed, details and link kept, nothing noted; Cem has deleted the account since.
  const g = JSON.parse(sql.exec('SELECT json FROM doc').one().json);
  for (const m of g.members) if (m.id !== 'anna000001') m.archived = true;
  sql.exec('UPDATE doc SET json = ?', JSON.stringify(g));
  sql.exec('DELETE FROM meta');
  sql.exec('DROP TABLE invites');
  sql.exec('CREATE TABLE invite (k TEXT PRIMARY KEY, secret TEXT NOT NULL)');
  sql.exec("INSERT INTO invite VALUES ('i', ?)", link.split('.')[1]);
  const d = await worker(a);
  await d('POST', '/api/auth/register', { name: 'Dora', email: 'dora@x.de', password: 'tester-passwort' });
  acc.exec("INSERT INTO invitations SELECT 'inv0000001', email_hash, ?, ?, NULL, NULL, 'Anna', 'T', 'x', 'ocean', ? FROM users WHERE name = 'Dora'", gid, link, Date.now());
  acc.exec("DELETE FROM memberships WHERE user_id IN (SELECT id FROM users WHERE name IN ('Ben', 'Cem'))");
  acc.exec("DELETE FROM users WHERE name = 'Cem'");
  const { Group } = await import('../src/index.js');
  const stub = a.env.GROUPS.get(gid);
  const again = new Group(stub.ctx, a.env); // woken by the new version
  a.env.GROUPS.get = () => again;

  assert.equal((await b('POST', `/api/join/${link}`, {})).status, 404);
  assert.ok(!sql.exec('SELECT json FROM doc').one().json.includes('DE89'));
  assert.equal((await a('GET', '/api/groups')).data.groups.length, 1);
  assert.deepEqual(sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id), ['anna000001', 'benb000001']);
  assert.equal(acc.exec('SELECT COUNT(*) AS n FROM former').one().n, 1);
  // Dora's open invitation has a link of its own now; the group's old one is dead for her too.
  const [inv] = (await d('GET', '/api/invitations')).data.invitations;
  assert.notEqual(inv.token, link);
  assert.equal((await d('GET', `/api/join/${link}`)).status, 404);
  const { version } = (await a('GET', `/api/groups/${gid}`)).data.group;
  new Group(stub.ctx, a.env); // only once
  assert.equal((await a('GET', `/api/groups/${gid}`)).data.group.version, version);
  assert.equal((await d('GET', `/api/join/${inv.token}`)).status, 200);
  assert.equal((await b('DELETE', '/api/me', gone)).status, 200);
  assert.deepEqual(sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id), ['anna000001']);
  assert.equal((await c('GET', '/api/me')).status, 401);
});

test('worker: an invite link lets one person in, once', async () => {
  const gid = 'grptrio005';
  const { a, b, c, link, newLink, archive, sql } = await trio(gid);
  const person = async (name) => {
    const call = await worker(a);
    await call('POST', '/api/auth/register', { name, email: `${name.toLowerCase()}@x.de`, password: 'tester-passwort' });
    return call;
  };
  const [d, e] = [await person('Dora'), await person('Emil')];
  const join = (call, token, newId) => call('POST', `/api/join/${token}`, { name: 'N', newId });
  const open = () => sql.exec('SELECT COUNT(*) AS n FROM invites').one().n;
  assert.notEqual(await newLink(), link); // every link is a new one, the others stay good

  // Looking, a member opening it, and a failed try do not use it up.
  assert.equal((await d('GET', `/api/join/${link}`)).status, 200);
  assert.equal((await b('POST', `/api/join/${link}`, {})).status, 200);
  assert.equal((await d('POST', `/api/join/${link}`, { memberId: 'cemc000001' })).status, 409);
  // Two at once: one gets in.
  const both = await Promise.all([join(d, link, 'dora000001'), join(e, link, 'emil000001')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 404]);
  const [inside, outside, id] = both[0].status === 200 ? [d, e, 'dora000001'] : [e, d, 'emil000001'];
  assert.equal((await outside('GET', `/api/join/${link}`)).status, 404);
  assert.equal((await outside('GET', `/api/groups/${gid}`)).status, 404);
  assert.equal((await join(inside, link, 'again00001')).data.group.me, id); // asked again (answer lost): just the group
  assert.equal(open(), 1);

  // By e-mail: declined, or sent again, the earlier one ends.
  const email = outside === e ? 'emil@x.de' : 'dora@x.de';
  const mine = async () => (await outside('GET', '/api/invitations')).data.invitations;
  await a('POST', `/api/groups/${gid}/invite-email`, { email });
  const [first] = await mine();
  await a('POST', `/api/groups/${gid}/invite-email`, { email });
  const [second] = await mine();
  assert.equal((await outside('GET', `/api/join/${first.token}`)).status, 404);
  await outside('DELETE', `/api/invitations/${second.id}`);
  assert.equal((await outside('GET', `/api/join/${second.token}`)).status, 404);
  await a('POST', `/api/groups/${gid}/invite-email`, { email: 'ben@x.de' }); // in the group already: nothing stays open
  assert.equal(open(), 1);

  // Sent by someone who is then removed: ends with them. Back by a link with an invitation still open: ends too.
  await b('POST', `/api/groups/${gid}/invite-email`, { email });
  assert.equal((await mine()).length, 1);
  await archive(a, 'benb000001');
  assert.equal((await mine()).length, 0);
  await a('POST', `/api/groups/${gid}/invite-email`, { email: 'ben@x.de' });
  const [ben] = (await b('GET', '/api/invitations')).data.invitations;
  assert.equal((await b('POST', `/api/join/${await newLink()}`, {})).status, 200);
  await archive(c, 'benb000001');
  assert.equal((await b('POST', `/api/join/${ben.token}`, {})).status, 404);
  assert.equal(open(), 0);
});

test('worker: invitations by e-mail are off: none sent, open ones neither shown nor good; links still work', async () => {
  const gid = 'grptrio006';
  const { a, newLink } = await trio(gid);
  const d = await worker(a);
  await d('POST', '/api/auth/register', { name: 'Dora', email: 'dora@x.de', password: 'tester-passwort' });
  await a('POST', `/api/groups/${gid}/invite-email`, { email: 'dora@x.de' });
  const [inv] = (await d('GET', '/api/invitations')).data.invitations;
  delete a.env.EMAIL_INVITES; // as in production: what core/invite.js says
  assert.equal((await a('POST', `/api/groups/${gid}/invite-email`, { email: 'x@x.de' })).status, 403);
  assert.deepEqual((await d('GET', '/api/invitations')).data.invitations, []);
  assert.equal((await d('GET', `/api/join/${inv.token}`)).status, 404);
  assert.equal((await d('POST', `/api/join/${inv.token}`, { name: 'Dora', newId: 'dora000001' })).status, 404);
  assert.equal((await d('POST', `/api/join/${await newLink()}`, { name: 'Dora', newId: 'dora000001' })).status, 200);
});

test('worker: push ends with the session: signed out, new password, signed out everywhere', async () => {
  const a = await worker();
  await a('POST', '/api/auth/register', { name: 'Anna', email: 'a@x.de', password: 'tester-passwort' });
  const sql = a.env.ACCOUNTS.get('global').sql;
  const push = (call) => (name) => call('POST', '/api/push', { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) } });
  const open = async (name) => {
    const call = await worker(a);
    await call('POST', '/api/auth/login', { email: 'a@x.de', password: 'tester-passwort' });
    assert.equal((await push(call)(name)).status, 200);
    return call;
  };
  const left = () => sql.exec('SELECT endpoint FROM push_subs ORDER BY endpoint').toArray().map((r) => r.endpoint.split('/').pop());
  await push(a)('own');
  const phone = await open('phone');
  await open('lost');
  assert.deepEqual(left(), ['lost', 'own', 'phone']);
  await phone('POST', '/api/auth/logout');
  assert.deepEqual(left(), ['lost', 'own']);
  sql.exec("INSERT INTO push_subs SELECT 'https://web.push.apple.com/older', user_id, p256dh, auth, created FROM push_subs LIMIT 1"); // by 1.5.2
  await a('POST', '/api/auth/password', { old: 'tester-passwort', password: 'neues-passwort' });
  assert.deepEqual(left(), ['own']);
  await a('POST', '/api/auth/logout-all');
  assert.deepEqual(left(), []);
  assert.equal(sql.exec('SELECT COUNT(*) AS n FROM push_session').one().n, 0);
});

test('worker: many changes at once are all saved; too much is put off (5xx), not refused', async () => {
  const gid = 'grptrio007';
  const { a } = await trio(gid);
  const at = new Date().toISOString();
  const ops = (n) => Array.from({ length: n }, (_, i) => ({ id: `opmany${String(i).padStart(5, '0')}`, at, type: 'member.update', memberId: 'anna000001', patch: { archived: false } }));
  const many = ops(250);
  many.push({ id: 'oplast0001', at, type: 'group.update', patch: { name: 'Letzte' } });
  assert.equal((await a('POST', `/api/groups/${gid}/ops`, { ops: many })).data.group.name, 'Letzte');
  assert.equal((await a('POST', `/api/groups/${gid}/ops`, { ops: ops(2001) })).status, 503);
  assert.equal((await a('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'opbig00001', x: 'a'.repeat(8_100_000) }] })).status, 503);
});

test('worker: who left comes back only themselves; without an account members can restore', async () => {
  const gid = 'grptrio008';
  const { a, b, newLink, archive } = await trio(gid);
  const ben = async () => (await a('GET', `/api/groups/${gid}`)).data.group.members.find((m) => m.id === 'benb000001');
  assert.equal((await b('POST', `/api/groups/${gid}/leave`)).status, 200);
  assert.equal((await archive(a, 'benb000001', false)).data.rejected.length, 1);
  await b('GET', '/api/groups');
  assert.equal((await b('GET', `/api/groups/${gid}`)).status, 404);
  assert.deepEqual([(await ben()).archived, (await ben()).claimed, (await ben()).pay], [true, true, undefined]);
  assert.equal((await b('POST', `/api/join/${await newLink()}`, {})).status, 200);
  assert.equal((await ben()).pay.iban, 'DE89370400440532013000');
  // Nobody's account: removed and restored as before, also once the account is deleted.
  await a('POST', `/api/groups/${gid}/ops`, { ops: [{ id: 'opadd00001', at: new Date().toISOString(), type: 'member.add', member: { id: 'dora000001', name: 'Dora' } }] });
  await archive(a, 'dora000001');
  assert.deepEqual((await archive(a, 'dora000001', false)).data.rejected, []);
  await b('POST', `/api/groups/${gid}/leave`);
  await b('DELETE', '/api/me', { password: 'tester-passwort' });
  assert.deepEqual((await archive(a, 'benb000001', false)).data.rejected, []);
  assert.deepEqual([(await ben()).archived, (await ben()).claimed, (await ben()).pay], [false, false, undefined]);
});

test('worker: wrong passwords stop the connection they come from, never the account', async () => {
  const pw = 'tester-passwort';
  const a = await worker();
  await a('POST', '/api/auth/register', { name: 'Anna', email: 'a@x.de', password: pw });
  const login = async (password, ip) => (await (await worker(a))('POST', '/api/auth/login', { email: 'a@x.de', password }, { 'cf-connecting-ip': ip })).status;
  // Many tries from many connections: the owner still gets in, on a new device too.
  for (let i = 0; i < 12; i++) assert.equal(await login('falsch-falsch', `9.9.9.${i}`), 401);
  assert.equal(await login(pw, '1.1.1.1'), 200);
  // Right ones do not count.
  for (let i = 0; i < 12; i++) assert.equal(await login(pw, '1.1.1.1'), 200);
  // Ten wrong ones from one connection: a pause there only, also when sent all at once.
  const many = await Promise.all(Array.from({ length: 14 }, () => login('falsch-falsch', '6.6.6.6')));
  assert.deepEqual([401, 429].map((s) => many.filter((x) => x === s).length), [10, 4]);
  assert.equal(await login(pw, '6.6.6.6'), 429);
  assert.equal(await login(pw, '1.1.1.1'), 200);
  // IPv6: one connection, however its addresses are written.
  for (let i = 0; i < 10; i++) await login('falsch-falsch', i % 2 ? `2001:db8::${i}` : `2001:0db8:0:0:a:b:c:${i}`);
  assert.equal(await login(pw, '2001:db8::ffff'), 429);
  assert.equal(await login(pw, '2001:db8:0:1::1'), 200);
  // Tries during the pause do not make it longer.
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 10 * 60_000;
    assert.equal(await login('falsch-falsch', '6.6.6.6'), 429);
    Date.now = () => realNow() + 16 * 60_000;
    assert.equal(await login(pw, '6.6.6.6'), 200);
  } finally {
    Date.now = realNow;
  }
});

test('worker: rates of many days: only what was asked for, today by the newest table, signed in only', async () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const saved = { caches: globalThis.caches, fetch: globalThis.fetch };
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async (url) => {
    const m = String(url).match(/currency-api@([\w-]+)\/|\/\/([\w-]+)\.currency-api/);
    const want = m?.[1] ?? m?.[2];
    const d = want === 'latest' ? day(-1) : want;
    if (d === day(0)) return new Response('{}', { status: 404 }); // not out yet
    return new Response(JSON.stringify({ date: d, eur: { eur: 1, pen: d === day(-1) ? 4 : 5, usd: 1.1 } }));
  };
  try {
    const call = await worker();
    const get = (dates, cur = 'PEN,EUR,XXX') => call('GET', `/api/rates/history?dates=${dates}&cur=${cur}`);
    assert.equal((await get(day(-3))).status, 401);
    await call('POST', '/api/auth/register', { name: 'Anna', email: 'a@x.de', password: 'tester-passwort' });
    const r = await get([day(-3), day(0)]);
    assert.deepEqual(r.data, { tables: { [day(-3)]: { PEN: 5, EUR: 1, XXX: null }, [day(-1)]: { PEN: 4, EUR: 1, XXX: null } }, failed: [] });
    for (const bad of [[''], ['2020-01-01'], [Array.from({ length: 13 }, (_, i) => day(-i))], [day(-3), 'pen']]) assert.equal((await get(...bad)).status, 400);
    globalThis.fetch = async () => {
      throw new Error('down');
    };
    assert.deepEqual((await get(day(-3))).data, { tables: {}, failed: [day(-3)] });
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('worker: an invitation shows group and inviter signed out, as long as the link is good', async () => {
  const gid = 'grptrio010';
  const { a, link, newLink } = await trio(gid);
  const out = await worker(a);
  const see = (l) => out('GET', `/api/invitation/${l}`);
  assert.deepEqual((await see(link)).data, { name: 'T', emoji: 'x', color: 'ocean', from: 'Anna' });
  assert.equal((await see(`${gid}.falschfalschfalsch`)).status, 404);
  const groups = a.env.GROUPS.all.size;
  assert.equal((await see('gibtesnicht.falschfalschfalsch')).status, 404);
  assert.equal(a.env.GROUPS.all.size, groups); // asking does not create one
  assert.equal((await out('GET', `/api/join/${link}`)).status, 401); // members' names only signed in
  await out('POST', '/api/auth/register', { name: 'Dora', email: 'd@x.de', password: 'tester-passwort' });
  assert.equal((await out('GET', `/api/join/${link}`)).data.from, 'Anna');
  assert.equal((await out('POST', `/api/join/${link}`, { name: 'Dora', newId: 'dora000001' })).status, 200);
  assert.equal((await see(link)).status, 404); // used
  const next = await newLink();
  for (let i = 0; i < 56; i++) await see(next);
  assert.equal((await see(next)).status, 404); // too many
});

test('worker: messages about entries changed, deleted, restored: to whom it concerns, only when money changed', async () => {
  const gid = 'grptrio011';
  const { a, b } = await trio(gid);
  const sent = [];
  a.env.ACCOUNTS.get('global').notify = async (origin, g, items) => void sent.push(...items);
  const all = { anna000001: 1, benb000001: 1, cemc000001: 1 };
  let n = 0;
  const run = async (call, ...list) => {
    sent.length = 0;
    const r = await call('POST', `/api/groups/${gid}/ops`, { ops: list.map((o) => ({ id: `opmsg000${++n}`, at: new Date().toISOString(), ...o })) });
    assert.deepEqual(r.data.rejected, []);
    await call.settled();
    return sent.map((i) => i.message.body);
  };
  const save = (more) => ({ type: 'expense.save', ccy: 'EUR', input: { id: 'exmsg00001', title: 'Hostel', category: 'stay', amount: 2000, currency: 'EUR', date: '2026-12-01', paidBy: 'anna000001', split: { mode: 'equal', values: all }, ...more } });
  const del = (deleted) => ({ type: 'expense.delete', expenseId: 'exmsg00001', deleted });
  const twice = (s) => [s, s].map((x) => x.replaceAll('_', '\u00a0'));

  assert.deepEqual(await run(a, save({})), twice('Anna hat „Hostel“ hinzugefügt · 20,00_€'));
  assert.deepEqual(await run(b, save({ amount: 20000 })), twice('Ben hat „Hostel“ geändert · 20,00_€ → 200,00_€'));
  assert.equal(sent[0].message.url, `/g/${gid}/a/exmsg00001`);
  assert.deepEqual(await run(b, save({ amount: 20000, title: 'Hostel Lima', note: 'x' })), []);
  // Taken out of the split: still told.
  assert.deepEqual(await run(a, save({ amount: 20000, split: { mode: 'equal', values: { ...all, cemc000001: 0 } } })), twice('Anna hat „Hostel“ geändert · 200,00_€'));
  assert.deepEqual(await run(a, del(true)), ['Anna hat „Hostel“ gelöscht · 200,00\u00a0€']); // Ben only
  assert.deepEqual(await run(a, del(false)), ['Anna hat „Hostel“ wiederhergestellt · 200,00\u00a0€']);
  // Undone within one go: nothing happened.
  assert.deepEqual(await run(a, del(true), del(false)), []);
  assert.deepEqual(await run(a, { type: 'payment.add', ccy: 'EUR', input: { id: 'paymsg0001', from: 'anna000001', to: 'benb000001', amount: 500, currency: 'EUR', date: '2026-12-02' } }, { type: 'expense.delete', expenseId: 'paymsg0001', deleted: true }), []);
});

test('worker: rates of a pair over a range, thinned out, always with the newest', async () => {
  const saved = { caches: globalThis.caches, fetch: globalThis.fetch };
  const store = new Map();
  globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, v) => store.set(r.url, v) } };
  const asked = [];
  let down = false;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    if (down) throw new Error('down');
    const from = Date.parse(new URL(url).searchParams.get('from'));
    const n = Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - from) / 86_400_000);
    return new Response(JSON.stringify(Array.from({ length: n + 1 }, (_, i) => ({ date: new Date(from + i * 86_400_000).toISOString().slice(0, 10), base: 'EUR', quote: 'PEN', rate: 1 + i }))));
  };
  try {
    const call = await worker();
    const get = (q) => call('GET', `/api/rates/pair?${q}`);
    assert.equal((await get('from=EUR&to=PEN&range=1w')).status, 401);
    await call('POST', '/api/auth/register', { name: 'Anna', email: 'a@x.de', password: 'tester-passwort' });
    assert.equal((await get('from=EUR&to=PEN&range=1w')).data.points.length, 8);
    const { points } = (await get('from=EUR&to=PEN&range=10y')).data;
    assert.ok(points.length > 150 && points.length <= 180);
    assert.deepEqual(points.at(-1), [new Date().toISOString().slice(0, 10), 3653]);
    assert.ok(points.every((p, i) => !i || p[0] > points[i - 1][0]));
    assert.equal(asked.length, 2);
    await get('from=EUR&to=PEN&range=10y');
    assert.equal(asked.length, 2); // from the cache
    for (const bad of ['from=EUR&to=EUR&range=1y', 'from=eur&to=PEN&range=1y', 'from=EUR&to=PEN&range=toString', 'from=EUR&to=PEN%26x&range=1y', '']) assert.equal((await get(bad)).status, 400, bad);
    down = true;
    assert.equal((await get('from=EUR&to=USD&range=1y')).status, 503);
  } finally {
    Object.assign(globalThis, saved);
  }
});
