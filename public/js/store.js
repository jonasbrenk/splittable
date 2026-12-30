// App state: the signed-in user and their groups.
// Every change is an op: applied locally at once (works offline), queued in an outbox, sent to the server.
// The server's answer replaces the local copy; ops not yet confirmed are re-applied on top.
import { api, ApiError } from './api.js';
import { db } from './db.js';
import { applyAll, newGroup } from './core/ops.js';
import { uid } from './core/expense.js';
import { latestRate, bookedRate } from './core/rates.js';
import { live } from './live.js';

const subs = new Set();
let user = null;
let remember = true; // false: keep nothing on the device
let server = {}; // gid → group as last confirmed by the server
let outbox = []; // { id, gid, kind: 'create' | 'op', ... }
let order = []; // group ids, newest first
let invitations = []; // invitations by e-mail to groups I am not in yet (from the server, not kept on the device)
let mutes = {}; // gid → muted: set here, not yet at the server (sent with every sync, works offline)
const views = new Map(); // gid → group with pending ops applied
const fresh = new Map(); // gid → ids of entries others just added (highlighted once)
let syncing = null;
let saving = Promise.resolve();
let online = navigator.onLine;
let syncedAt = null; // when everything was last up to date with the server (kept on the device)

const ANSWER = 8000; // ms to wait where the page shows nothing else meanwhile
const SLOW = 4000; // ms without an answer until a sync asks whether the server can be reached at all

const BACK = 2500; // ms the header says "Online" once the connection is back
const LEAVE = 600; // ms an entry's mark takes to go once it was sent
let backAt = 0;
let waited = false; // something could not be sent right away
const sentAt = new Map(); // id of an entry that had to wait → when it was sent
let synced = () => {};

const now = () => new Date().toISOString();

function changed() {
  views.clear();
  saving = (remember ? db.set('state', { user, server, outbox, order, mutes }) : db.clear()).catch(() => {});
  watch();
  subs.forEach((fn) => fn());
}

/** Live connections for the groups the server has. */
function watch() {
  live.watch(user ? order.filter((id) => server[id] && !outbox.some((o) => o.gid === id && o.kind === 'create')) : []);
}

function view(gid) {
  if (!views.has(gid)) {
    const base = server[gid];
    if (!base) return null;
    const ops = outbox.filter((o) => o.gid === gid && o.kind === 'op').map((o) => estimated(o.op, base.currency));
    views.set(gid, ops.length ? applyAll(base, ops, base.me) : base);
  }
  return views.get(gid);
}

/**
 * Until the server puts in the rate of the day, an entry in another currency counts at the newest rate on hand (else it
 * would count 0 and the balance would only move once the server answered). Only for the local view: the op is sent
 * without it.
 */
function estimated(op, currency) {
  const to = op.ccy ?? currency;
  const fill = (i) => (i?.currency && i.currency !== to && i.rate == null && i.base == null ? { ...i, rate: latestRate(i.currency, to) } : i);
  if (op.type === 'expense.save' || op.type === 'payment.add') return { ...op, input: fill(op.input) };
  if (op.type === 'import' && Array.isArray(op.entries)) return { ...op, entries: op.entries.map((x) => ({ ...x, input: fill(x?.input) })) };
  return op;
}

/**
 * An entry in another currency gets its rate right away from a table on hand (offline too): the server keeps it when
 * that table gives it (src/rates.js fillRates), so the balance shown at once is the final one.
 */
function book(op) {
  const fill = (i) => {
    if (!i?.currency || i.currency === op.ccy || i.rate != null || !i.date) return i;
    const b = bookedRate(i.currency, op.ccy, i.date);
    return b ? { ...i, ...b } : i;
  };
  if (!op.ccy) return op;
  if (op.type === 'expense.save' || op.type === 'payment.add') return { ...op, input: fill(op.input) };
  if (op.type === 'import' && Array.isArray(op.entries)) return { ...op, entries: op.entries.map((x) => ({ ...x, input: fill(x.input) })) };
  return op;
}

function queue(gid, op) {
  op = book(op);
  outbox.push({ id: op.id, gid, kind: 'op', op: { ...op, at: now() } });
  changed();
  sync();
}

function setOnline(v) {
  if (!v && outbox.length) waited = true;
  if (online === v) return;
  if (online === false) {
    backAt = Date.now();
    setTimeout(() => subs.forEach((fn) => fn()), BACK);
  }
  online = v;
  subs.forEach((fn) => fn());
}

const visible = () => document.visibilityState === 'visible';

/** Does the server answer at all? */
const reachable = () => api('/me', { timeout: SLOW }).then(() => true, (err) => err instanceof ApiError);

async function exchange() {
  await flush();
  await sendMutes();
  const at = now();
  await pull();
  if (unsaved || !user) return;
  syncedAt = at;
  if (remember) db.set('synced', at).catch(() => {});
}

/** Sends the outbox, then pulls groups that changed elsewhere. One run at a time. */
let again = false; // something was queued while a sync ran (maybe after its flush): one more run
function sync() {
  if (!user) return Promise.resolve();
  if (syncing) {
    again = true;
    return syncing;
  }
  // A connection that is there but dead never fails, it only takes forever (a large receipt may too, hence the question).
  let running = true;
  let answered = true;
  const slow = setTimeout(async () => {
    if (online && visible() && !(await reachable()) && running && visible()) setOnline(false);
  }, SLOW);
  syncing = (async () => {
    try {
      try {
        await exchange();
      } catch (err) {
        // One request failed (e.g. cut off while the app was in the background): not offline if the server answers.
        if (err instanceof ApiError || !online || !(await reachable())) throw err;
        await exchange();
      }
      setOnline(true);
      if (waited && !outbox.length) {
        waited = false;
        if (!refused) synced();
        refused = false;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) await signedOut();
      else if (!(err instanceof ApiError)) {
        answered = false;
        if (outbox.length) waited = true;
        if (visible()) setOnline(false); // in the background requests just get cut off
      }
    } finally {
      running = false;
      clearTimeout(slow);
      syncing = null;
      const more = again && (outbox.length > 0 || Object.keys(mutes).length > 0) && answered;
      again = false;
      if (more) sync();
    }
  })();
  return syncing;
}

let refused = false; // something that waited was not taken (then nothing claims that all went well)
let unsaved = false; // after the last sync: something the server could not take (it is sent again)

// What the server refuses for good (invalid, no longer in the group, …). Anything else is kept and sent again.
const FINAL = new Set([400, 404, 409, 413]);

// One request takes at most 8 MB; receipts are up to 3 MB each.
const MAX_OPS = 100;
const MAX_BYTES = 4_000_000;
const bytes = (x) => new TextEncoder().encode(JSON.stringify(x)).length;

/** The entries an op changes. */
const entryIds = (op) => [op.input?.id, op.expenseId, ...(op.entries ?? []).map((x) => x?.input?.id)].filter(Boolean);

async function flush() {
  // A group the server cannot take right now (e.g. 5xx) waits for the next sync; the other groups go on.
  const later = new Set();
  const failed = (err, gid) => {
    if (!(err instanceof ApiError) || err.status === 401) throw err; // offline or signed out: stop
    if (FINAL.has(err.status)) {
      refused = true;
      return false;
    }
    later.add(gid);
    return true;
  };
  for (;;) {
    const first = outbox.find((o) => !later.has(o.gid));
    if (!first) {
      if (unsaved !== later.size > 0) {
        unsaved = !unsaved;
        subs.forEach((fn) => fn());
      }
      return;
    }
    if (first.kind === 'create') {
      try {
        const r = await api('/groups', { method: 'POST', body: { group: first.group, meId: first.meId } });
        server[first.gid] = r.group;
      } catch (err) {
        if (failed(err, first.gid)) continue;
        // Rejected for good: drop the local group.
        delete server[first.gid];
        order = order.filter((id) => id !== first.gid);
        outbox = outbox.filter((o) => o.gid !== first.gid);
        changed();
        continue;
      }
      outbox = outbox.filter((o) => o !== first);
      changed();
      continue;
    }
    // The group's ops in order, up to its next non-op, as many as fit in one request (at least one); the rest follows.
    const batch = [];
    let size = 0;
    for (const o of outbox) {
      if (o.gid !== first.gid) continue;
      if (o.kind !== 'op') break;
      size += bytes(o.op);
      if (batch.length && (batch.length === MAX_OPS || size > MAX_BYTES)) break;
      batch.push(o);
    }
    try {
      const r = await api(`/groups/${first.gid}/ops`, { method: 'POST', timeout: 120_000, body: { ops: batch.map((o) => o.op) } });
      if (server[first.gid]) noteFresh(server[first.gid], r.group);
      server[first.gid] = r.group;
      if (r.rejected?.length) refused = true;
      if (waited || unsaved) for (const o of batch) for (const id of entryIds(o.op)) sentAt.set(id, Date.now());
    } catch (err) {
      if (failed(err, first.gid)) continue;
    }
    const sent = new Set(batch.map((o) => o.id));
    outbox = outbox.filter((o) => !sent.has(o.id));
    changed();
  }
}

async function pull() {
  pullInvitations();
  const { groups } = await api('/groups', { timeout: 15_000 });
  let dirty = false;
  for (const { id, version } of groups) {
    if (server[id]?.version === version || outbox.some((o) => o.gid === id)) continue;
    const before = server[id];
    server[id] = (await api(`/groups/${id}`, { timeout: 60_000 })).group;
    if (before) noteFresh(before, server[id]);
    if (!order.includes(id)) order.unshift(id);
    dirty = true;
  }
  const known = new Set(groups.map((g) => g.id));
  for (const id of Object.keys(server)) {
    if (!known.has(id) && !outbox.some((o) => o.gid === id)) {
      delete server[id];
      order = order.filter((x) => x !== id);
      dirty = true;
    }
  }
  if (dirty) changed();
}

/** Group mutes set on this device: to the server (a group I am no longer in: dropped). */
async function sendMutes() {
  for (const [gid, muted] of Object.entries(mutes)) {
    try {
      user = (await api(`/groups/${gid}/push`, { method: 'PUT', body: { muted } })).user;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 401) throw err; // offline or signed out: next sync
      if (err.status >= 500) continue;
    }
    if (mutes[gid] === muted) delete mutes[gid]; // unless changed again meanwhile
    changed();
  }
}

/** Entries someone else added since `before` (shown highlighted once). */
function noteFresh(before, after) {
  const known = new Set(before.expenses.map((e) => e.id));
  const ids = after.expenses.filter((e) => !known.has(e.id) && !e.deleted && e.createdBy !== after.me).map((e) => e.id);
  if (ids.length) fresh.set(after.id, [...(fresh.get(after.id) ?? []), ...ids]);
}

/** Fetched with every sync; a change re-renders (badge, cards on the group list). */
async function pullInvitations() {
  try {
    const { invitations: list } = await api('/invitations');
    if (JSON.stringify(list) !== JSON.stringify(invitations)) {
      invitations = list;
      subs.forEach((fn) => fn());
    }
  } catch {
    /* offline or an older server: keep what we have */
  }
}

async function signedOut() {
  user = null;
  invitations = [];
  mutes = {};
  syncedAt = null;
  waited = false;
  sentAt.clear();
  fresh.clear();
  server = {};
  outbox = [];
  order = [];
  await db.clear().catch(() => {});
  await caches.delete('photos').catch(() => {});
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('sf-invite-')) localStorage.removeItem(k);
  } catch {
    /* private mode */
  }
  changed();
}

async function signedIn(u, keep) {
  if (db.unread()) await db.clear().catch(() => {}); // never mixed with what an account before left there
  user = u;
  remember = keep;
  changed();
  return sync();
}

/** Someone was removed here, and the server does not know yet. */
const removing = (gid) => outbox.some((o) => o.gid === gid && o.op?.type === 'member.update' && o.op.patch?.archived);

const LOGIN_KEY = 'sf-login';
function rememberLogin(email) {
  try {
    if (email) localStorage.setItem(LOGIN_KEY, email);
    else localStorage.removeItem(LOGIN_KEY);
  } catch {}
}

// Signing out ends the session at the server too. Without a connection that waits (also over a restart of the app): the
// cookie, which the app cannot delete itself, would sign in again.
const LOGOUT_KEY = 'sf-logout';
const loggingOut = () => {
  try {
    return localStorage.getItem(LOGOUT_KEY) !== null;
  } catch {
    return false;
  }
};
function markLogout(on) {
  try {
    if (on) localStorage.setItem(LOGOUT_KEY, '1');
    else localStorage.removeItem(LOGOUT_KEY);
  } catch {
    /* private mode */
  }
}
let ending = null;
/** Ends the session if that is still to be done. One request at a time; never throws. */
function endSession() {
  if (!loggingOut()) return Promise.resolve();
  ending ??= api('/auth/logout', { method: 'POST', timeout: 10_000 })
    .then(() => markLogout(false), () => {})
    .finally(() => (ending = null));
  return ending;
}
/** Before signing in: nothing may end the new session later. */
async function beforeSignIn() {
  await endSession();
  markLogout(false);
}

export const store = {
  subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  },

  async init() {
    if (loggingOut()) {
      await signedOut(); // closed in the middle of it
      await endSession();
    }
    const saved = await db.get('state').catch(() => null);
    if (saved) ({ user, server, outbox, order, mutes = {} } = saved);
    waited = outbox.length > 0;
    if (user) syncedAt = (await db.get('synced').catch(() => null)) ?? null;
    if (!user && !loggingOut()) {
      // A session cookie may exist without local data (e.g. after reinstalling).
      try {
        user = (await api('/me', { timeout: ANSWER })).user;
      } catch {
        /* not signed in or offline */
      }
    }
    addEventListener('online', () => (user ? sync() : endSession()));
    addEventListener('offline', () => setOnline(false));
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && (user ? sync() : endSession()));
    // Changes by others arrive live (a new version → sync). Without a connection, every 20 s; with it, every 5 min
    // to be safe (each check asks every group: kept rare, for the free plan's requests per day).
    live.start((gid, version) => server[gid]?.version !== version && sync());
    let tick = 0;
    setInterval(() => {
      tick++;
      if (document.visibilityState === 'visible' && (!live.connected() || tick % 15 === 0)) sync();
    }, 20_000);
    watch();
    sync();
  },

  sync,
  /** Resolves once the latest state is written to the device. */
  saved: () => saving,
  user: () => user,
  online: () => online,
  /** ms since the connection came back, for a short while; else null. */
  backFor: () => (online && Date.now() - backAt < BACK ? Date.now() - backAt : null),
  /** ms since an entry that had to wait was sent, while its mark goes; else null. */
  sentFor: (id) => (Date.now() - (sentAt.get(id) ?? 0) < LEAVE ? Date.now() - sentAt.get(id) : null),
  /** `fn` when everything that had to wait has been sent. */
  onSynced: (fn) => (synced = fn),
  /** When the groups were last up to date with the server (ISO), or null: not known. */
  syncedAt: () => syncedAt,
  /** The server refused something for now (an error on its side); it is sent again with every sync. */
  unsaved: () => unsaved,
  pending: () => outbox.length + Object.keys(mutes).length,
  /** Entries others just added to the group, once (then forgotten). */
  takeFresh(gid) {
    const ids = fresh.get(gid) ?? [];
    fresh.delete(gid);
    return ids;
  },
  /**
   * Ids of entries with changes not yet at the server, of a group or (without `gid`) of all. Empty while
   * they are just being sent: only what really has to wait is marked.
   */
  waiting(gid) {
    const ids = new Set();
    if (online && !unsaved) return ids;
    for (const o of outbox) {
      if ((gid && o.gid !== gid) || o.kind !== 'op') continue;
      for (const id of entryIds(o.op)) ids.add(id);
    }
    return ids;
  },

  // ---- account ----
  async register(name, email, password, remember = true) {
    await beforeSignIn();
    await signedIn((await api('/auth/register', { method: 'POST', body: { name, email, password, remember } })).user, remember);
    rememberLogin(email);
  },
  async login(email, password, remember = true) {
    await beforeSignIn();
    await signedIn((await api('/auth/login', { method: 'POST', body: { email, password, remember } })).user, remember);
    rememberLogin(email);
  },
  async logout() {
    markLogout(true);
    await endSession();
    rememberLogin(null);
    await signedOut();
  },
  /** The e-mail used to sign in on this device (the server keeps only a hash): lets the password manager match the
   * saved login when changing the password. */
  loginEmail: () => localStorage.getItem(LOGIN_KEY) || '',
  /** Name and payment details ({ name?, paypal?, iban? }); every group shows them right away (server side). */
  async updateMe(patch) {
    user = (await api('/me', { method: 'PATCH', body: patch })).user;
    changed();
    sync();
  },
  /** Push messages about this group muted (on all my devices): at once here, at the server with the next sync. */
  muted: (gid) => (gid in mutes ? mutes[gid] : !!user?.muted?.includes(gid)),
  setMuted(gid, muted) {
    mutes[gid] = muted;
    changed();
    sync();
  },
  changePassword: (old, password) => api('/auth/password', { method: 'POST', body: { old, password } }),
  /** Deletes the account (see the server: groups only I use go with it); this device is signed out. */
  async deleteAccount(password) {
    await api('/me', { method: 'DELETE', body: { password } });
    rememberLogin(null);
    await signedOut();
  },

  // ---- reading ----
  groups: () => order.map(view).filter(Boolean),
  group: (id) => view(id),
  me: (gid) => server[gid]?.me ?? null,
  member: (g, id) => g.members.find((m) => m.id === id),
  expense: (g, id) => g.expenses.find((e) => e.id === id),

  // ---- groups ----
  createGroup({ name, emoji, color, photo, currency, others }) {
    const id = uid();
    const meId = uid();
    const members = [{ id: meId, name: user.name }, ...others.map((n) => ({ id: uid(), name: n }))];
    const group = { id, name, emoji, color, photo, currency, members };
    const g = newGroup({ ...group, at: now() });
    server[id] = { ...g, members: g.members.map((m) => ({ ...m, claimed: m.id === meId })), me: meId, version: 0 };
    order.unshift(id);
    outbox.push({ id: uid(), gid: id, kind: 'create', group, meId });
    changed();
    sync();
    return server[id];
  },

  /** An invite link for one person. One is kept ready on the device, so sharing works at once and offline, until it was
   * shared (inviteUsed) or someone is no longer in the group (inviteNo). */
  async invite(gid) {
    const cached = store.inviteLink(gid);
    if (cached) return cached;
    if (removing(gid)) await store.sent(gid); // the link is new after that
    const no = view(gid)?.inviteNo ?? 0;
    const url = location.origin + (await api(`/groups/${gid}/invite`, { method: 'POST' })).path;
    try {
      localStorage.setItem(`sf-invite-${gid}`, `${no} ${url}`);
    } catch {
      /* private mode */
    }
    return url;
  },
  inviteLink(gid) {
    try {
      const kept = localStorage.getItem(`sf-invite-${gid}`);
      if (!kept || removing(gid)) return null;
      const [no, url] = kept.split(' '); // without a number: from an older version, no longer good
      return url && Number(no) === (view(gid)?.inviteNo ?? 0) ? url : null;
    } catch {
      return null;
    }
  },
  /** The link kept ready was given to someone: the next person gets a new one. */
  inviteUsed(gid) {
    try {
      localStorage.removeItem(`sf-invite-${gid}`);
    } catch {
      /* private mode */
    }
    store.invite(gid).catch(() => {});
  },
  preview: (token) => api(`/join/${token}`, { timeout: ANSWER }),
  /** Who invites to what ({ name, emoji, color, from }), also signed out. */
  teaser: (token) => api(`/invitation/${token}`, { timeout: ANSWER }),

  // ---- invitations by e-mail ----
  invitations: () => invitations,
  /** Always "sent" when the address is valid (the server does not tell whether it has an account). */
  inviteByEmail: (gid, email, memberId = null) =>
    api(`/groups/${gid}/invite-email`, { method: 'POST', body: { email, ...(memberId ? { memberId } : {}) } }),
  /** Joins as the place meant for me, or as a new member. Throws when that place was taken meanwhile. */
  async acceptInvitation(inv) {
    const choice = inv.memberId ? { memberId: inv.memberId } : { name: user.name };
    const g = await store.join(inv.token, choice).catch(async (err) => {
      // The server gave the invitation a new link meanwhile: once more with that.
      if (err.status !== 404) throw err;
      await pullInvitations();
      const now = invitations.find((x) => x.id === inv.id);
      if (!now || now.token === inv.token) throw err;
      return store.join(now.token, choice);
    });
    invitations = invitations.filter((x) => x.id !== inv.id);
    changed();
    return g;
  },
  async declineInvitation(inv) {
    invitations = invitations.filter((x) => x.id !== inv.id);
    subs.forEach((fn) => fn());
    await api(`/invitations/${inv.id}`, { method: 'DELETE' }).catch(() => {});
  },
  async join(token, choice) {
    const r = await api(`/join/${token}`, { method: 'POST', body: { ...choice, newId: uid() } });
    server[r.group.id] = r.group;
    if (!order.includes(r.group.id)) order.unshift(r.group.id);
    changed();
    return r.group;
  },

  /** Deletes the group for all members. Needs a connection, unless it never reached the server. */
  /** Leaves a group (settled, not made by me): it is gone from this device. Throws ApiError or offline. */
  async leaveGroup(gid) {
    await sync(); // my last changes first
    await api(`/groups/${gid}/leave`, { method: 'POST' });
    delete server[gid];
    order = order.filter((id) => id !== gid);
    outbox = outbox.filter((o) => o.gid !== gid);
    changed();
  },
  async deleteGroup(gid) {
    const local = outbox.some((o) => o.gid === gid && o.kind === 'create');
    if (!local) {
      try {
        await api(`/groups/${gid}`, { method: 'DELETE' });
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) throw err; // 404: already gone
      }
    }
    delete server[gid];
    order = order.filter((id) => id !== gid);
    outbox = outbox.filter((o) => o.gid !== gid);
    changed();
  },

  updateGroup: (gid, patch) => queue(gid, { id: uid(), type: 'group.update', patch }),
  addMember(gid, name) {
    const id = uid();
    queue(gid, { id: uid(), type: 'member.add', member: { id, name } });
    return id;
  },
  /** Waits until what is queued for the group reached the server; throws when it could not (offline). */
  async sent(gid) {
    for (let i = 0; i < 3 && outbox.some((o) => o.gid === gid); i++) await sync();
    if (outbox.some((o) => o.gid === gid)) throw new Error('offline');
  },
  updateMember: (gid, memberId, patch) => queue(gid, { id: uid(), type: 'member.update', memberId, patch }),

  /** New group currency for a group with entries; `{ rates, tables }` from ratesFor() in core/rates.js (the server puts in its own). */
  changeCurrency: (gid, to, { rates, tables }) => queue(gid, { id: uid(), type: 'group.currency', from: view(gid).currency, to, rates, tables }),

  saveExpense(gid, input) {
    const id = input.id ?? uid();
    queue(gid, { id: uid(), type: 'expense.save', ccy: view(gid)?.currency, input: { ...input, id } });
    return { id };
  },
  /** `base`: the exact group-currency amount it settles (paying the open amount in another currency). */
  addPayment(gid, { from, to, amount, date, currency, rate, base, full }) {
    const id = uid();
    queue(gid, { id: uid(), type: 'payment.add', ccy: view(gid)?.currency, input: { id, from, to, amount, date, ...(full ? { full: true } : {}), ...(currency ? { currency, ...(rate ? { rate } : {}), ...(base ? { base } : {}) } : {}) } });
    return { id };
  },
  /** entries: [{ kind: 'expense', input } | { kind: 'payment', input: { from, to, amount, date } }] (group currency). */
  importEntries(gid, entries, source) {
    const withIds = entries.map((x) => ({ kind: x.kind, input: { ...x.input, id: uid() } }));
    queue(gid, { id: uid(), type: 'import', ccy: view(gid)?.currency, source, entries: withIds });
  },
  setDeleted: (gid, expenseId, deleted) => queue(gid, { id: uid(), type: 'expense.delete', expenseId, deleted }),
};
