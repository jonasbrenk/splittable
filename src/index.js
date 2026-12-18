// Worker entry: JSON API under /api/*. Everything else is served from static assets.
import { Accounts } from './accounts.js';
import { Group } from './group.js';
import { rates, ratesInto, fillRates, retarget } from './rates.js';
import { HttpError, body, cookie, json } from './http.js';
import { hmac, sha256 } from './crypto.js';

export { Accounts, Group };

const COOKIE = '__Host-sf';
const YEAR = 365 * 86_400;
const ID = /^[a-z0-9]{6,32}$/;

const accounts = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('global'));
const group = (env, id) => env.GROUPS.get(env.GROUPS.idFromName(id));

/** remember: persistent for a year (renewed on use); otherwise only until the app/browser is closed. */
function sessionCookie(token, { remember = true, clear = false } = {}) {
  const age = clear ? '; Max-Age=0' : remember ? `; Max-Age=${YEAR}` : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax${age}`;
}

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

/**
 * The pages people share (the app, an invite link): link previews (iOS share sheet, messengers) get absolute image
 * URLs, and an invite link the group's name.
 */
async function page(request, env, url) {
  const res = await env.ASSETS.fetch(request);
  if (typeof HTMLRewriter === 'undefined' || !(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  try {
    let title = null;
    const m = url.pathname.match(/^\/einladung\/([a-z0-9]{6,32})\.([A-Za-z0-9_-]{10,40})$/);
    if (m) title = (await group(env, m[1]).preview(m[2], null).catch(() => null))?.name ?? null;
    const set = (value) => ({ element: (e) => value && e.setAttribute('content', value) });
    return new HTMLRewriter()
      .on('meta[property="og:image"]', set(new URL('/icons/icon-512.png', url.origin).href))
      .on('meta[property="og:url"]', set(url.href))
      .on('meta[property="og:title"]', set(title))
      .on('meta[property="og:description"]', set(title && 'Einladung zur Gruppe auf Splittable'))
      .on('link[rel="apple-touch-icon"]', { element: (e) => e.setAttribute('href', new URL('/icons/apple-touch-icon.png', url.origin).href) })
      .transform(res);
  } catch (err) {
    console.error(err);
    return res; // the page as it is, without the extras
  }
}

/** The API. Returns a Response or throws HttpError. */
async function api(request, env, ctx, path) {
  const method = request.method;
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';

  // Writes only from our own pages.
  if (method !== 'GET' && method !== 'HEAD') {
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
    if (r.error) throw new HttpError(429, 'Zu viele Versuche. Später nochmal.');
    return json({ user: r.user }, { headers: { 'set-cookie': sessionCookie(r.token, { remember }) } });
  }
  if (path === '/api/auth/login' && method === 'POST') {
    const b = await body(request, 10_000);
    const c = credentials(b, false);
    const remember = b.remember !== false;
    const r = await accounts(env).login({ emailHash: await emailHash(env, c.email), password: c.password, ip, remember });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Später nochmal.');
    if (r.error) throw new HttpError(401, 'E-Mail oder Passwort falsch');
    return json({ user: r.user }, { headers: { 'set-cookie': sessionCookie(r.token, { remember }) } });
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
    const r = await accounts(env).changePassword({ userId: uid, old: String(b.old ?? ''), password: b.password, ip });
    if (r.error === 'limit') throw new HttpError(429, 'Zu viele Versuche. Später nochmal.');
    if (r.error) throw new HttpError(401, 'Altes Passwort falsch');
    return json({ ok: true }, { headers });
  }
  if (path === '/api/me' && method === 'GET') return json({ user: s.user }, { headers });
  if (path === '/api/me' && method === 'PATCH') {
    const name = String((await body(request, 10_000)).name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) throw new HttpError(400, 'Name fehlt');
    const user = await accounts(env).rename(uid, name);
    // The name in every group follows right away.
    await Promise.all((await accounts(env).groups(uid)).map((id) => group(env, id).version(uid, user.name)));
    return json({ user }, { headers });
  }

  // ---- groups ----
  if (path === '/api/groups' && method === 'GET') {
    const ids = await accounts(env).groups(uid);
    const versions = await Promise.all(ids.map((id) => group(env, id).version(uid, s.user.name)));
    return json({ groups: ids.map((id, i) => ({ id, version: versions[i] })).filter((g) => g.version) }, { headers });
  }
  if (path === '/api/groups' && method === 'POST') {
    const b = await body(request);
    if (!ID.test(b.group?.id ?? '')) throw new HttpError(400, 'Ungültig');
    let r;
    try {
      r = await group(env, b.group.id).create({ group: { ...b.group, at: new Date().toISOString() }, userId: uid, meId: b.meId, userName: s.user.name });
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
      if (!p) throw new HttpError(404, 'Link ungültig');
      return json(p, { headers });
    }
    if (method === 'POST') {
      const b = await body(request, 10_000);
      const r = await group(env, gid).join(secret, uid, {
        memberId: typeof b.memberId === 'string' ? b.memberId : null,
        name: typeof b.name === 'string' ? b.name : '',
        newId: typeof b.newId === 'string' ? b.newId : '',
        userName: s.user.name,
      });
      if (r.error === 'invite') throw new HttpError(404, 'Link ungültig');
      if (r.error === 'taken') throw new HttpError(409, 'Schon vergeben');
      if (r.error) throw new HttpError(400, 'Name fehlt');
      await accounts(env).addMembership(uid, gid);
      await accounts(env).dropInvitation(uid, { groupId: gid });
      return json(r, { headers });
    }
  }

  // ---- invitations by e-mail ----
  if (path === '/api/invitations' && method === 'GET') {
    return json({ invitations: await accounts(env).invitations(uid) }, { headers });
  }
  m = path.match(/^\/api\/invitations\/([a-z0-9]{6,32})$/);
  if (m && method === 'DELETE') {
    await accounts(env).dropInvitation(uid, { id: m[1] });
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
      if (!(await stub.destroy(uid))) throw new HttpError(404, 'Nicht gefunden');
      await accounts(env).removeGroup(gid);
      return json({ ok: true }, { headers });
    }
    if (rest === '/ops' && method === 'POST') {
      const b = await body(request);
      if (!Array.isArray(b.ops)) throw new HttpError(400, 'Ungültig');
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
        op.rates = r;
      }
      const r = await stub.ops(uid, b.ops);
      if (r.error) throw new HttpError(404, 'Nicht gefunden');
      return json(r, { headers });
    }
    if (rest === '/invite' && method === 'POST') {
      const secret = await stub.invite(uid);
      if (!secret) throw new HttpError(404, 'Nicht gefunden');
      return json({ path: `/einladung/${gid}.${secret}` }, { headers });
    }
    if (rest === '/invite-email' && method === 'POST') {
      const b = await body(request, 10_000);
      const email = typeof b.email === 'string' ? b.email.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, 'E-Mail prüfen');
      const secret = await stub.invite(uid);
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
      if (!ok) throw new HttpError(429, 'Zu viele Einladungen heute. Morgen wieder.');
      return json({ ok: true }, { headers });
    }
    const p = rest.match(/^\/photos\/([a-f0-9]{20})$/);
    if (p && method === 'GET') {
      const photo = await stub.photo(uid, p[1]);
      if (!photo) throw new HttpError(404, 'Nicht gefunden');
      return new Response(photo.data, { headers: { 'content-type': photo.mime, 'cache-control': 'private, max-age=31536000, immutable' } });
    }
  }

  throw new HttpError(404, 'Nicht gefunden');
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname.startsWith('/einladung/')) return page(request, env, url);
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
