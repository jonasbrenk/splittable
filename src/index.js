// Worker entry: JSON API under /api/*. Everything else is served from static assets.
import { Accounts } from './accounts.js';
import { Group } from './group.js';
import { rates, ratesInto, fillRates, retarget } from './rates.js';
import { HttpError, body, cookie, json } from './http.js';
import { hmac, sha256 } from './crypto.js';
import { entryMessages } from './notify.js';
import { pushService } from './push.js';
import { EMAIL_INVITES } from '../public/js/core/invite.js';
import { iban as checkIban, paypalName } from '../public/js/core/pay.js';

export { Accounts, Group };

const COOKIE = '__Host-sf';
const DEVICE = '__Host-sfd'; // this device has signed in before (see Accounts.trust); stays when signing out
const YEAR = 365 * 86_400;
const ID = /^[a-z0-9]{6,32}$/;

const accounts = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('global'));
const group = (env, id) => env.GROUPS.get(env.GROUPS.idFromName(id));

/** remember: persistent for a year (renewed on use); otherwise only until the app/browser is closed. */
function sessionCookie(token, { remember = true, clear = false } = {}) {
  const age = clear ? '; Max-Age=0' : remember ? `; Max-Age=${YEAR}` : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax${age}`;
}

const deviceHash = async (request) => {
  const token = cookie(request, DEVICE);
  return token && token.length <= 100 ? sha256(token) : null;
};

/** The cookies after signing in. A device not to be remembered gets no lasting one. */
async function signedIn(request, env, r, remember) {
  const cookies = [sessionCookie(r.token, { remember })];
  const token = remember && (await accounts(env).trust(r.user.id, await deviceHash(request)));
  if (token) cookies.push(deviceCookie(token));
  return json({ user: r.user }, { headers: { 'set-cookie': cookies } });
}

const deviceCookie = (token) => `${DEVICE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${YEAR}`;

const emailInvites = (env) => env.EMAIL_INVITES ?? EMAIL_INVITES;

const emailHash = (env, email) => {
  if (!env.EMAIL_KEY) throw new Error('EMAIL_KEY secret missing');
  return hmac(env.EMAIL_KEY, String(email).trim().toLowerCase());
};

function credentials(b, withName) {
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, 'E-Mail prüfen');
  if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Passwort: mindestens 8 Zeichen');
  if (withName && (!name || name.length > 40)) throw new HttpError(400, 'Name fehlt');
  return { email, password, name };
}

async function auth(request, env) {
  const token = cookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const tokenHash = await sha256(token);
  const s = await accounts(env).session(tokenHash);
  return s && { ...s, token, tokenHash };
}

async function requireUser(request, env) {
  const s = await auth(request, env);
  if (!s) throw new HttpError(401, 'Nicht angemeldet');
  return s;
}

/** Forgets invitations by e-mail to this user (see Accounts.dropInvitation), also at their groups. */
async function dropInvitation(env, uid, which) {
  for (const { groupId, secret } of await accounts(env).dropInvitation(uid, which)) await group(env, groupId).revoke([secret]);
}

/** The API. Returns a Response or throws HttpError. */
async function api(request, env, ctx, path) {
  const method = request.method;
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';

  // Writes (and live connections, which carry the cookie too) only from our own pages.
  if ((method !== 'GET' && method !== 'HEAD') || request.headers.get('upgrade')) {
    // Behind a dev proxy the Worker sees another host, so the forwarded host counts too.
    let host = null;
    try {
      host = new URL(request.headers.get('origin')).host;
    } catch {
      /* missing or malformed */
    }
    const own = [new URL(request.url).host, request.headers.get('host'), request.headers.get('x-forwarded-host')];
    if (!host || !own.includes(host)) throw new HttpError(403, 'Origin');
  }

  if (path === '/api/rates' && method === 'GET') return rates(request, ctx);

  // ---- accounts ----
  if (path === '/api/auth/register' && method === 'POST') {
    const b = await body(request, 10_000);
    const c = credentials(b, true);
    const remember = b.remember !== false;
    const r = await accounts(env).register({ emailHash: await emailHash(env, c.email), password: c.password, name: c.name, ip, remember });
    if (r.error === 'taken') throw new HttpError(409, 'Diese E-Mail ist schon registriert');
    if (r.error) throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    return signedIn(request, env, r, remember);
  }
  if (path === '/api/auth/login' && method === 'POST') {
    const b = await body(request, 10_000);
    const c = credentials(b, false);
    const remember = b.remember !== false;
    const r = await accounts(env).login({ emailHash: await emailHash(env, c.email), password: c.password, ip, remember, deviceHash: await deviceHash(request) });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    if (r.error) throw new HttpError(401, 'E-Mail oder Passwort falsch');
    return signedIn(request, env, r, remember);
  }
  if (path === '/api/auth/recover' && method === 'POST') {
    const b = await body(request, 10_000);
    const c = credentials(b, false);
    const remember = b.remember !== false;
    const r = await accounts(env).recover({ emailHash: await emailHash(env, c.email), code: String(b.code ?? ''), password: c.password, ip, remember });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    if (r.error) throw new HttpError(401, 'E-Mail oder Code falsch');
    return signedIn(request, env, r, remember);
  }
  if (path === '/api/auth/logout' && method === 'POST') {
    const s = await auth(request, env);
    if (s) await accounts(env).logout(s.tokenHash);
    return json({ ok: true }, { headers: { 'set-cookie': sessionCookie('', { clear: true }) } });
  }

  const s = await requireUser(request, env);
  const headers = s.refresh && s.remember ? { 'set-cookie': sessionCookie(s.token) } : {};
  const uid = s.user.id;

  if (path === '/api/auth/logout-all' && method === 'POST') {
    await accounts(env).logoutAll(uid);
    return json({ ok: true }, { headers: { 'set-cookie': sessionCookie('', { clear: true }) } });
  }
  if (path === '/api/auth/password' && method === 'POST') {
    const b = await body(request, 10_000);
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) throw new HttpError(400, 'Passwort: mindestens 8 Zeichen');
    const r = await accounts(env).changePassword({ userId: uid, old: String(b.old ?? ''), password: b.password, ip, tokenHash: s.tokenHash, deviceHash: await deviceHash(request) });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    if (r.error) throw new HttpError(401, 'Altes Passwort falsch');
    return json({ ok: true, user: r.user }, { headers });
  }
  if (path === '/api/auth/recovery-code' && method === 'POST') {
    const b = await body(request, 10_000);
    const r = await accounts(env).createRecovery({ userId: uid, password: String(b.password ?? ''), ip });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    if (r.error) throw new HttpError(401, 'Passwort falsch');
    return json(r, { headers });
  }
  if (path === '/api/me' && method === 'GET') return json({ user: s.user }, { headers });
  if (path === '/api/me' && method === 'PATCH') {
    // Name and payment details; only the fields sent change.
    const b = await body(request, 10_000);
    const patch = {};
    if ('name' in b) {
      patch.name = String(b.name ?? '').trim().replace(/\s+/g, ' ');
      if (!patch.name || patch.name.length > 40) throw new HttpError(400, 'Name fehlt');
    }
    if ('paypal' in b) {
      patch.paypal = paypalName(b.paypal);
      if (patch.paypal === false) throw new HttpError(400, 'PayPal.me-Name prüfen');
    }
    if ('iban' in b) {
      patch.iban = checkIban(b.iban);
      if (patch.iban === false) throw new HttpError(400, 'IBAN prüfen');
    }
    const user = await accounts(env).update(uid, patch);
    // Every group shows it right away.
    await Promise.all((await accounts(env).groups(uid)).map((id) => group(env, id).version(uid, user)));
    return json({ user }, { headers });
  }

  if (path === '/api/me' && method === 'DELETE') {
    // Deleting the account (with its password): groups forget it, then all that was kept for it goes.
    const b = await body(request, 10_000);
    const r = await accounts(env).checkPassword({ userId: uid, password: String(b.password ?? ''), ip });
    if (r === 'limit') throw new HttpError(429, 'Zu viele Versuche. Bitte später erneut versuchen.');
    if (r !== 'ok') throw new HttpError(401, 'Passwort falsch');
    for (const gid of await accounts(env).allGroups(uid)) {
      if ((await group(env, gid).forget(uid)) === 'deleted') await accounts(env).removeGroup(gid);
    }
    await accounts(env).erase(uid);
    return json({ ok: true }, { headers: { 'set-cookie': sessionCookie('', { clear: true }) } });
  }

  // ---- push ----
  if (path === '/api/push/key' && method === 'GET') return json({ key: (await accounts(env).vapid()).publicKey }, { headers });
  if (path === '/api/push' && (method === 'POST' || method === 'DELETE')) {
    const b = await body(request, 10_000);
    const endpoint = typeof b.endpoint === 'string' ? b.endpoint : '';
    if (endpoint.length > 1000 || !pushService(endpoint)) throw new HttpError(400, 'Ungültig');
    if (method === 'DELETE') {
      await accounts(env).unsubscribe(uid, endpoint);
      return json({ ok: true }, { headers });
    }
    const key = /^[A-Za-z0-9_-]{16,200}$/;
    const { p256dh, auth } = b.keys ?? {};
    if (!key.test(p256dh ?? '') || !key.test(auth ?? '')) throw new HttpError(400, 'Ungültig');
    await accounts(env).subscribe(uid, { endpoint, p256dh, auth }, s.tokenHash);
    return json({ ok: true }, { headers });
  }

  // ---- groups ----
  if (path === '/api/groups' && method === 'GET') {
    const ids = await accounts(env).groups(uid);
    const versions = await Promise.all(ids.map((id) => group(env, id).version(uid, s.user)));
    // Signed in since before devices were noted: noted now.
    if (s.remember && !cookie(request, DEVICE)) headers['set-cookie'] = [headers['set-cookie'] ?? [], deviceCookie(await accounts(env).trust(uid))].flat();
    return json({ groups: ids.map((id, i) => ({ id, version: versions[i] })).filter((g) => g.version), recovery: s.user.recovery }, { headers });
  }
  if (path === '/api/groups' && method === 'POST') {
    const b = await body(request);
    if (!ID.test(b.group?.id ?? '')) throw new HttpError(400, 'Ungültig');
    let r;
    try {
      r = await group(env, b.group.id).create({ group: { ...b.group, at: new Date().toISOString() }, userId: uid, meId: b.meId, user: s.user });
    } catch {
      throw new HttpError(400, 'Ungültig');
    }
    if (r.error) throw new HttpError(409, 'Ungültig');
    await accounts(env).addMembership(uid, b.group.id);
    return json(r, { headers });
  }

  let m = path.match(/^\/api\/join\/([a-z0-9]{6,32})\.([A-Za-z0-9_-]{10,40})$/);
  if (m) {
    const [, gid, secret] = m;
    if (method === 'GET') {
      const p = await group(env, gid).preview(secret, uid);
      if (!p) throw new HttpError(404, 'Link ungültig oder schon benutzt');
      return json(p, { headers });
    }
    if (method === 'POST') {
      const b = await body(request, 10_000);
      const r = await group(env, gid).join(secret, uid, {
        memberId: typeof b.memberId === 'string' ? b.memberId : null,
        name: typeof b.name === 'string' ? b.name : '',
        newId: typeof b.newId === 'string' ? b.newId : '',
        user: s.user,
      });
      if (r.error === 'invite') throw new HttpError(404, 'Link ungültig oder schon benutzt');
      if (r.error === 'taken') throw new HttpError(409, 'Schon vergeben');
      if (r.error) throw new HttpError(400, 'Name fehlt');
      await accounts(env).addMembership(uid, gid);
      await dropInvitation(env, uid, { groupId: gid });
      return json(r, { headers });
    }
  }

  // ---- invitations by e-mail ----
  if (path === '/api/invitations' && method === 'GET') {
    return json({ invitations: emailInvites(env) ? await accounts(env).invitations(uid) : [] }, { headers });
  }
  m = path.match(/^\/api\/invitations\/([a-z0-9]{6,32})$/);
  if (m && method === 'DELETE') {
    await dropInvitation(env, uid, { id: m[1] });
    return json({ ok: true }, { headers });
  }

  m = path.match(/^\/api\/groups\/([a-z0-9]{6,32})(\/.*)?$/);
  if (m) {
    const [, gid, rest = ''] = m;
    const stub = group(env, gid);
    if (rest === '' && method === 'GET') {
      const g = await stub.get(uid);
      if (!g) throw new HttpError(404, 'Nicht gefunden');
      return json({ group: g }, { headers });
    }
    if (rest === '' && method === 'DELETE') {
      const err = await stub.destroy(uid);
      if (err === 'forbidden') throw new HttpError(404, 'Nicht gefunden');
      if (err === 'owner') throw new HttpError(403, 'Nur wer die Gruppe erstellt hat, kann sie löschen');
      await accounts(env).removeGroup(gid);
      return json({ ok: true }, { headers });
    }
    if (rest === '/leave' && method === 'POST') {
      const { error: err, revoked } = await stub.leave(uid);
      if (err === 'forbidden') throw new HttpError(404, 'Nicht gefunden');
      if (err === 'owner') throw new HttpError(409, 'Du hast die Gruppe erstellt und kannst sie nur löschen');
      if (err === 'balance') throw new HttpError(409, 'Erst ausgleichen');
      await accounts(env).dropMembership(uid, gid);
      await dropInvitation(env, uid, { groupId: gid });
      if (revoked.length) await accounts(env).dropInvitations(gid, revoked);
      return json({ ok: true }, { headers });
    }
    if (rest === '/ops' && method === 'POST') {
      // Too much at once: 503, not 413 (apps up to 1.5.2 send everything they have in one go, and forget what is refused
      // with 4xx; with 5xx they keep it, and a newer version sends it in parts).
      const b = await body(request).catch((err) => {
        throw err.status === 413 ? new HttpError(503, 'Zu groß') : err;
      });
      if (!Array.isArray(b.ops)) throw new HttpError(400, 'Ungültig');
      if (b.ops.length > 2000) throw new HttpError(503, 'Zu viel auf einmal');
      // Rates come from here, not from the app (the same tables, see rates.js): of every entry's day, and for a
      // change of group currency.
      let cur = (await stub.get(uid))?.currency;
      for (const op of b.ops) {
        retarget(op, cur);
        if (op?.type === 'group.currency' && op.from === cur && typeof op.to === 'string') cur = op.to;
        if (!(await fillRates(new URL(request.url).origin, ctx, op))) throw new HttpError(503, 'Kurse gerade nicht verfügbar');
        if (op?.type !== 'group.currency' || typeof op.to !== 'string') continue;
        const r = await ratesInto(new URL(request.url).origin, ctx, op.to, op.rates);
        if (!r) throw new HttpError(503, 'Kurse gerade nicht verfügbar');
        op.rates = r.rates;
        op.tables = r.tables;
      }
      const { events, access, revoked, ...r } = await stub.ops(uid, b.ops);
      if (r.error) throw new HttpError(404, 'Nicht gefunden');
      // Removed members lose the group (and can be invited again).
      for (const [userId, inGroup] of Object.entries(access ?? {})) {
        await (inGroup ? accounts(env).addMembership(userId, gid) : accounts(env).dropMembership(userId, gid));
        if (!inGroup) await dropInvitation(env, userId, { groupId: gid }); // an old one would let them back in
      }
      if (revoked?.length) await accounts(env).dropInvitations(gid, revoked);
      if (events?.length) ctx.waitUntil(accounts(env).notify(new URL(request.url).origin, gid, entryMessages(r.group, events)));
      return json(r, { headers });
    }
    if (rest === '/live' && method === 'GET') {
      // WebSocket: the group object announces every new version (the app then syncs).
      if (request.headers.get('upgrade') !== 'websocket') throw new HttpError(426, 'WebSocket');
      if (!(await stub.version(uid))) throw new HttpError(404, 'Nicht gefunden');
      return stub.fetch(request);
    }
    if (rest === '/push' && method === 'PUT') {
      if (!(await stub.version(uid))) throw new HttpError(404, 'Nicht gefunden');
      const user = await accounts(env).mute(uid, gid, (await body(request, 1000)).muted === true);
      return json({ user }, { headers });
    }
    if (rest === '/invite' && method === 'POST') {
      const secret = await stub.invite(uid);
      if (!secret) throw new HttpError(404, 'Nicht gefunden');
      return json({ path: `/einladung/${gid}.${secret}` }, { headers });
    }
    if (rest === '/invite-email' && method === 'POST') {
      if (!emailInvites(env)) throw new HttpError(403, 'Einladung per E-Mail ist abgeschaltet. Bitte den Link teilen.');
      const b = await body(request, 10_000);
      const email = typeof b.email === 'string' ? b.email.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, 'E-Mail prüfen');
      const secret = await stub.invite(uid, true);
      if (!secret) throw new HttpError(404, 'Nicht gefunden');
      const p = await stub.preview(secret, uid);
      // Optional: the place in the group meant for them (must still be free).
      const slot = typeof b.memberId === 'string' ? p.members.find((x) => x.id === b.memberId && !x.claimed) : null;
      const ok = await accounts(env).invite({
        fromId: uid,
        emailHash: await emailHash(env, email),
        inv: {
          groupId: gid, token: `${gid}.${secret}`, memberId: slot?.id ?? null, memberName: slot?.name ?? null,
          fromName: s.user.name, groupName: p.name, emoji: p.emoji ?? null, color: p.color ?? null,
        },
      });
      const unused = ok ? ok.unused : [secret];
      if (unused.length) await stub.revoke(unused);
      if (!ok) throw new HttpError(429, 'Tageslimit für Einladungen erreicht. Morgen geht es wieder.');
      if (ok.notify) {
        const message = { title: p.name, body: `${s.user.name} lädt dich in die Gruppe ein`, url: '/', tag: `i-${gid}` };
        ctx.waitUntil(accounts(env).notify(new URL(request.url).origin, null, [{ userId: ok.notify, message }]));
      }
      return json({ ok: true }, { headers });
    }
    const p = rest.match(/^\/photos\/([a-f0-9]{20})$/);
    if (p && method === 'GET') {
      const photo = await stub.photo(uid, p[1]);
      if (!photo) throw new HttpError(404, 'Nicht gefunden');
      return new Response(photo.data, { headers: { 'content-type': photo.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
    }
  }

  throw new HttpError(404, 'Nicht gefunden');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, ctx, url.pathname);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, { status: err.status });
      console.error(err);
      return json({ error: 'Fehler. Bitte nochmal versuchen.' }, { status: 500 });
    }
  },
};
