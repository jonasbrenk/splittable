// One Durable Object per group: the group document, who (which account) is which member,
// applied op ids (so retries are harmless), photos, and the open invitations (each lets one person in). Open apps keep a WebSocket here
// and hear of every new version at once.
import { DurableObject } from 'cloudflare:workers';
import { apply, newGroup, OpError } from '../public/js/core/ops.js';
import { EMAIL_INVITES } from '../public/js/core/invite.js';
import { balances } from '../public/js/core/balances.js';
import { randomId, randomToken } from './crypto.js';

const DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s;
const INVITE_DAYS = 90; // by e-mail; as in accounts.js
const MAX_LINKS = 100; // open invite links per group (the oldest goes)
const PHOTO_URL = /\/photos\/([a-f0-9]{20})/g;

export class Group extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.#schema();
    this.#tidy();
    // Keep-alive pings are answered without waking the object.
    if (ctx.setWebSocketAutoResponse) ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** The tables (made on start, and again after the group was deleted). */
  #schema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS doc (k TEXT PRIMARY KEY, json TEXT NOT NULL, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS links (member_id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL);
      -- Open invitations, gone once used: links to share (email 0), and those sent to an e-mail address (1).
      CREATE TABLE IF NOT EXISTS invites (secret TEXT PRIMARY KEY, by_user TEXT, email INTEGER NOT NULL, at INTEGER NOT NULL);
      -- owner: member id; inviteNo: how often all open links were made void; v, report: see #tidy.
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }

  #meta(k) {
    return this.sql.exec('SELECT v FROM meta WHERE k = ?', k).toArray()[0]?.v ?? null;
  }

  #setMeta(k, v) {
    this.sql.exec('INSERT OR REPLACE INTO meta VALUES (?, ?)', k, String(v));
  }

  /**
   * Once per group stored by version 1.5.0 or older: its one invite link, good for any number of people, ends, and
   * payment details of those no longer in the group go.
   */
  #tidy() {
    if (this.#meta('v') === '2') return;
    const d = this.#load();
    if (!d) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DROP TABLE IF EXISTS invite');
      if (d.g.members.some((m) => m.archived)) this.#save(d.g, ++d.version);
      this.#setMeta('report', 1); // the rest needs the Accounts object: with the next request (#report)
      this.#setMeta('v', 2);
    });
  }

  /**
   * Second half of #tidy: Accounts notes who was in the group and says which of those accounts no longer exist; open
   * invitations by e-mail get a secret of their own.
   */
  async #report() {
    if (!this.#meta('report')) return;
    const d = this.#load();
    if (!d) return;
    const former = [...this.#access(d.g)].filter(([, inGroup]) => !inGroup).map(([userId]) => userId);
    try {
      const accounts = this.env.ACCOUNTS.get(this.env.ACCOUNTS.idFromName('global'));
      const { gone, secrets } = await accounts.adoptGroup(d.g.id, former);
      for (const userId of gone) this.sql.exec('DELETE FROM links WHERE user_id = ?', userId);
      for (const s of secrets) this.sql.exec('INSERT OR IGNORE INTO invites VALUES (?, NULL, 1, ?)', s, Date.now());
      this.sql.exec("DELETE FROM meta WHERE k = 'report'");
    } catch (err) {
      console.error('report', err); // again with the next request
    }
  }

  /** WebSocket from an app (the Worker has checked the account is a member): tells it of each new version. */
  fetch(request) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response(null, { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage() {} // only pings, answered above

  webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {
      /* already closed */
    }
  }

  #broadcast(version) {
    for (const ws of this.ctx.getWebSockets?.() ?? []) {
      try {
        ws.send(JSON.stringify({ version }));
      } catch {
        /* closing */
      }
    }
  }

  #load() {
    const r = this.sql.exec("SELECT json, version FROM doc WHERE k = 'g'").toArray()[0];
    return r ? { g: JSON.parse(r.json), version: r.version } : null;
  }

  #save(g, version) {
    for (const m of g.members) if (m.archived) delete m.pay; // no longer in the group: not kept
    this.sql.exec("INSERT OR REPLACE INTO doc VALUES ('g', ?, ?)", JSON.stringify(g), version);
    this.#broadcast(version);
  }

  /** The account's member, also when removed from the group. */
  #linkOf(userId) {
    return this.sql.exec('SELECT member_id FROM links WHERE user_id = ?', userId).toArray()[0]?.member_id ?? null;
  }

  /** The account's member while in the group. Removed (archived): no access at all, until invited again. */
  #memberOf(userId, g = this.#load()?.g) {
    const id = this.#linkOf(userId);
    const m = id && g?.members.find((x) => x.id === id);
    return m && !m.archived ? id : null;
  }

  /**
   * Who made the group: only they may delete it, and nobody can remove them. With their account deleted, the
   * longest-linked member still in the group takes over, for good (never someone removed, also not once back).
   */
  #owner(g) {
    const active = new Set(g.members.filter((m) => !m.archived).map((m) => m.id));
    const linked = this.sql.exec('SELECT member_id FROM links ORDER BY rowid').toArray().map((r) => r.member_id).filter((id) => active.has(id));
    const owner = this.#meta('owner');
    if (linked.includes(owner)) return owner;
    if (linked.length) this.#setMeta('owner', linked[0]);
    return linked[0] ?? null;
  }

  /** Accounts whose members are in the group (true) or removed from it (false). */
  #access(g) {
    const archived = new Map(g.members.map((m) => [m.id, m.archived]));
    return new Map(this.sql.exec('SELECT member_id, user_id FROM links').toArray().map((r) => [r.user_id, !archived.get(r.member_id)]));
  }

  #userOf(memberId) {
    return this.sql.exec('SELECT user_id FROM links WHERE member_id = ?', memberId).toArray()[0]?.user_id ?? null;
  }

  /**
   * A member with an account shows the account's name (in every group, not renamed by others) and how to pay them
   * back. True when something changed.
   */
  #profile(g, memberId, user) {
    const m = g.members.find((x) => x.id === memberId);
    if (!m || !user) return false;
    const before = JSON.stringify([m.name, m.pay]);
    const n = typeof user.name === 'string' ? user.name.trim().replace(/\s+/g, ' ').slice(0, 40) : '';
    if (n) m.name = n;
    const pay = { ...(user.paypal ? { paypal: user.paypal } : {}), ...(user.iban ? { iban: user.iban } : {}) };
    if (Object.keys(pay).length) m.pay = pay;
    else delete m.pay;
    return JSON.stringify([m.name, m.pay]) !== before;
  }

  #view(g, version, me) {
    const claimed = new Set(this.sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id));
    // Payment details only of those in the group.
    const shown = (m) => {
      if (!m.archived) return m;
      const { pay, ...rest } = m;
      return rest;
    };
    return { ...g, members: g.members.map((m) => ({ ...shown(m), claimed: claimed.has(m.id) })), owner: this.#owner(g), inviteNo: Number(this.#meta('inviteNo') ?? 0), me, version };
  }

  /** Deletes the photos the group no longer shows (replaced, removed): at once, nothing keeps them. */
  #collectPhotos(g) {
    const used = new Set([...JSON.stringify(g).matchAll(PHOTO_URL)].map((m) => m[1]));
    for (const { id } of this.sql.exec('SELECT id FROM photos').toArray()) if (!used.has(id)) this.sql.exec('DELETE FROM photos WHERE id = ?', id);
  }

  /**
   * Moves data-URL photos out of the document into the photos table. A link to a photo this group does not have (any
   * more: e.g. from an app that was offline while it was replaced): none.
   */
  #storePhotos(gid, value) {
    if (typeof value !== 'string') return value;
    const link = value.match(/^\/api\/groups\/([a-z0-9]+)\/photos\/([a-f0-9]{20})$/);
    if (link) return link[1] === gid && this.sql.exec('SELECT 1 FROM photos WHERE id = ?', link[2]).toArray().length ? value : null;
    const m = value.match(DATA_URL);
    if (!m) return value;
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bytes.length > 1_800_000) throw new OpError('photo size');
    const id = randomId();
    this.sql.exec('INSERT INTO photos VALUES (?, ?, ?)', id, m[1], bytes);
    return `/api/groups/${gid}/photos/${id}`;
  }

  create({ group, userId, meId, user }) {
    if (this.#load()) return { error: 'exists' };
    const g = newGroup(group);
    if (!g.members.some((m) => m.id === meId)) return { error: 'me' };
    this.#profile(g, meId, user);
    g.photo = this.#storePhotos(g.id, g.photo);
    this.sql.exec('INSERT INTO links VALUES (?, ?)', meId, userId);
    this.#setMeta('owner', meId);
    this.#setMeta('v', 2);
    this.#save(g, 1);
    return { group: this.#view(g, 1, meId) };
  }

  get(userId) {
    const d = this.#load();
    const me = d && this.#memberOf(userId, d.g);
    return me ? this.#view(d.g, d.version, me) : null;
  }

  /** The group's version for a member; with `user`, their name and payment details follow their account first. */
  async version(userId, user) {
    await this.#report();
    const d = this.#load();
    const me = d && this.#memberOf(userId, d.g);
    if (!me) return null;
    if (this.#profile(d.g, me, user)) this.#save(d.g, ++d.version);
    return d.version;
  }

  /**
   * Applies ops in order. Already-applied ids are skipped; invalid ops are rejected individually. `events`: entries
   * added, changed, deleted or restored, with the accounts of the other members they concern (to notify). `access`: accounts
   * removed from the group or back in it ({ userId: true | false }). `revoked`: secrets of
   * invitations by e-mail that ended because someone was removed.
   */
  ops(userId, ops) {
    const d = this.#load();
    const me = d && this.#memberOf(userId, d.g);
    if (!me) return { error: 'forbidden' };
    const rejected = [];
    const touched = new Map(); // entry id → the entry before these ops (null: new)
    const before = this.#access(d.g);
    let changed = false;
    let revoked = [];
    const access = {};
    let photos = false; // an op set a photo: old ones may be unused now
    this.ctx.storage.transactionSync(() => {
      for (const raw of ops) {
        if (!raw || typeof raw.id !== 'string' || this.sql.exec('SELECT 1 FROM ops WHERE id = ?', raw.id).toArray().length) continue;
        const now = new Date();
        const at = Date.parse(raw.at);
        const op = { ...raw, at: Number.isFinite(at) && at <= now.getTime() ? new Date(at).toISOString() : now.toISOString() };
        try {
          const trial = structuredClone(d.g);
          // Members with an account keep the account's name.
          if (op.type === 'member.update' && op.patch && 'name' in op.patch && this.sql.exec('SELECT 1 FROM links WHERE member_id = ?', op.memberId).toArray().length) {
            throw new OpError('claimed');
          }
          if (op.type === 'member.update' && op.patch?.archived && op.memberId === this.#owner(d.g)) throw new OpError('owner');
          // With an account they come back only themselves, by a new invite link (join): it shows the group their payment details.
          if (op.type === 'member.update' && op.patch && 'archived' in op.patch && !op.patch.archived && d.g.members.find((m) => m.id === op.memberId)?.archived
            && this.sql.exec('SELECT 1 FROM links WHERE member_id = ?', op.memberId).toArray().length) {
            throw new OpError('consent');
          }
          if (op.patch?.photo !== undefined || op.input?.photo !== undefined) photos = true;
          if (op.patch && 'photo' in op.patch) op.patch = { ...op.patch, photo: this.#storePhotos(d.g.id, op.patch.photo) };
          if (op.input && op.input.photo) op.input = { ...op.input, photo: this.#storePhotos(d.g.id, op.input.photo) };
          const entryId = { 'expense.save': op.input?.id, 'payment.add': op.input?.id, 'expense.delete': op.expenseId }[op.type];
          const old = entryId && d.g.expenses.find((e) => e.id === entryId);
          apply(trial, op, me, true); // strict: every rate set (index.js puts them in)
          if (entryId && !touched.has(entryId)) touched.set(entryId, old ?? null);
          d.g = trial;
          changed = true;
          this.sql.exec('INSERT INTO ops VALUES (?, ?)', op.id, now.getTime());
        } catch (err) {
          if (!(err instanceof OpError)) throw err;
          rejected.push(op.id);
          this.sql.exec('INSERT INTO ops VALUES (?, ?)', op.id, now.getTime());
        }
      }
      if (changed) {
        this.#save(d.g, ++d.version);
        if (photos) this.#collectPhotos(d.g);
      }
      for (const [userId, inGroup] of this.#access(d.g)) if (before.get(userId) !== inGroup) access[userId] = inGroup;
      const removed = Object.keys(access).filter((id) => !access[id]);
      if (removed.length) revoked = this.#voidInvites(removed);
    });
    return { group: this.#view(d.g, d.version, me), rejected, access, revoked, events: [...touched].map(([id, old]) => this.#event(d.g, id, old, me)).filter(Boolean) };
  }

  /**
   * What happened to an entry (`old`: before, null when new) and whom it concerns, before or now, besides who did it:
   * { kind: 'add' | 'edit' | 'delete' | 'restore', entry, old, users: [{ memberId, userId }] }. Null when nobody's money
   * changed (title, note, photo …).
   */
  #event(g, id, old, me) {
    const entry = g.expenses.find((e) => e.id === id);
    if (!entry) return null;
    const [was, is] = [!!old && !old.deleted, !entry.deleted];
    const kind = was && is ? 'edit' : is ? (old ? 'restore' : 'add') : was ? 'delete' : null;
    if (!kind) return null;
    const people = (e) => (e.type === 'expense' ? Object.keys(e.shares).filter((m) => !(e.split?.values?.[m] === 0)) : Object.keys(e.shares));
    const money = (e) => JSON.stringify([e.amount, e.currency, e.paidBy, e.split?.mode, Object.entries(e.split?.values ?? {}).filter(([, v]) => v > 0).sort()]);
    if (kind === 'edit' && money(old) === money(entry)) return null;
    const members = new Set([entry, ...(kind === 'edit' ? [old] : [])].flatMap((e) => [e.paidBy, ...people(e)]));
    members.delete(me);
    for (const m of g.members) if (m.archived) members.delete(m.id);
    const users = [...members].map((memberId) => ({ memberId, userId: this.#userOf(memberId) })).filter((u) => u.userId);
    return users.length ? { kind, entry, old, users } : null;
  }

  /** Deletes the group for everyone: only who made it. 'forbidden' if not a member, 'owner' if someone else. */
  async destroy(userId) {
    const g = this.#load()?.g;
    const me = this.#memberOf(userId, g);
    if (!me) return 'forbidden';
    if (me !== this.#owner(g)) return 'owner';
    for (const ws of this.ctx.getWebSockets?.() ?? []) ws.close(1000, 'deleted');
    // All of its storage is freed (photos included); the empty tables are made again for requests still coming in.
    await this.ctx.storage.deleteAll();
    this.#schema();
    return null;
  }

  /**
   * The account is deleted: its link and payment details go, also when it had left the group. Its member stays with
   * its entries (the others' records), now without an account. With no other account in the group (only removed ones
   * at most, who cannot get in any more), the whole group goes: 'deleted'.
   */
  async forget(userId) {
    const id = this.#linkOf(userId);
    if (!id) return null;
    const d = this.#load();
    if (!d || ![...this.#access(d.g)].some(([other, inGroup]) => inGroup && other !== userId)) {
      for (const ws of this.ctx.getWebSockets?.() ?? []) ws.close(1000, 'deleted');
      await this.ctx.storage.deleteAll();
      this.#schema();
      return 'deleted';
    }
    this.sql.exec('DELETE FROM links WHERE user_id = ?', userId);
    this.sql.exec('DELETE FROM invites WHERE by_user = ? AND email = 0', userId);
    this.sql.exec('UPDATE invites SET by_user = NULL WHERE by_user = ?', userId);
    const m = d.g.members.find((x) => x.id === id);
    if (m) {
      delete m.pay;
      this.#save(d.g, ++d.version);
    }
    return null;
  }

  /**
   * Leaves the group: their member stays (with their entries), as removed. Only when settled, and not who made it
   * (they delete it). Returns { revoked } (see ops) or { error: 'forbidden' | 'owner' | 'balance' }.
   */
  leave(userId) {
    const d = this.#load();
    const me = d && this.#memberOf(userId, d.g);
    if (!me) return { error: 'forbidden' };
    if (me === this.#owner(d.g)) return { error: 'owner' };
    if ((balances(d.g)[me] ?? 0) !== 0) return { error: 'balance' };
    d.g.members.find((m) => m.id === me).archived = true;
    const revoked = this.#voidInvites([userId]);
    this.#save(d.g, ++d.version);
    return { revoked };
  }

  photo(userId, id) {
    if (!this.#memberOf(userId)) return null;
    const r = this.sql.exec('SELECT mime, data FROM photos WHERE id = ?', id).toArray()[0];
    return r ? { mime: r.mime, data: r.data } : null;
  }

  /** A new invitation for one person, from this member: its secret. `email`: sent to an address, else a link to share. */
  invite(userId, email = false) {
    if (!this.#memberOf(userId)) return null;
    const secret = randomToken(18);
    this.sql.exec('INSERT INTO invites VALUES (?, ?, ?, ?)', secret, userId, email ? 1 : 0, Date.now());
    this.sql.exec('DELETE FROM invites WHERE email = 1 AND at < ?', Date.now() - INVITE_DAYS * 86_400_000);
    this.sql.exec('DELETE FROM invites WHERE email = 0 AND secret NOT IN (SELECT secret FROM invites WHERE email = 0 ORDER BY at DESC, rowid DESC LIMIT ?)', MAX_LINKS);
    return secret;
  }

  /** Invitations no longer wanted (declined, replaced, not sent after all). */
  revoke(secrets) {
    for (const s of secrets) this.sql.exec('DELETE FROM invites WHERE secret = ?', s);
  }

  /**
   * Someone is no longer in the group: no link they may know lets them back in, so all open links go, and what they sent
   * by e-mail (returned, for the Accounts object to forget). Invitations others sent by e-mail stay.
   */
  #voidInvites(userIds) {
    const sent = userIds.flatMap((id) => this.sql.exec('SELECT secret FROM invites WHERE email = 1 AND by_user = ?', id).toArray().map((r) => r.secret));
    this.sql.exec('DELETE FROM invites WHERE email = 0');
    this.revoke(sent);
    this.#setMeta('inviteNo', Number(this.#meta('inviteNo') ?? 0) + 1); // apps drop the link they kept ready
    return sent;
  }

  #checkInvite(secret) {
    const r = this.sql.exec('SELECT email, at FROM invites WHERE secret = ?', secret).toArray()[0];
    if (r?.email && !(this.env.EMAIL_INVITES ?? EMAIL_INVITES)) return false; // sent before they were switched off
    return !!r && !(r.email && r.at < Date.now() - INVITE_DAYS * 86_400_000);
  }

  /** The name of who made an invitation, or null. */
  #inviter(g, secret) {
    const by = this.sql.exec('SELECT by_user FROM invites WHERE secret = ?', secret).toArray()[0]?.by_user;
    return (by && g.members.find((m) => m.id === this.#linkOf(by))?.name) || null;
  }

  /** What anyone with a good link sees, also signed out: the group and who invites, nothing else. */
  async teaser(secret) {
    await this.#report();
    const d = this.#load();
    if (!d || !this.#checkInvite(secret)) return null;
    return { name: d.g.name, emoji: d.g.emoji, color: d.g.color, from: this.#inviter(d.g, secret) };
  }

  /** What someone invited sees before joining (it does not use up the invitation). Members see it with any link. */
  async preview(secret, userId) {
    await this.#report();
    const d = this.#load();
    if (!d || !(this.#memberOf(userId, d.g) || this.#checkInvite(secret))) return null;
    const claimed = new Set(this.sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id));
    return {
      id: d.g.id,
      name: d.g.name,
      emoji: d.g.emoji,
      color: d.g.color,
      from: this.#inviter(d.g, secret),
      member: !!this.#memberOf(userId, d.g),
      members: d.g.members.filter((m) => !m.archived).map((m) => ({ id: m.id, name: m.name, claimed: claimed.has(m.id) })),
    };
  }

  /**
   * Joins as an existing, unclaimed member, or as a new member with `name`; the invitation is used up. Members get the
   * group with any link, which stays good (also when the answer to their joining got lost and the app asks again).
   */
  async join(secret, userId, { memberId, name, newId, user }) {
    await this.#report();
    // From here on nothing waits: two people with the same link cannot both get in.
    const d = this.#load();
    const me = d && this.#memberOf(userId, d.g);
    if (me) return { group: this.#view(d.g, d.version, me) };
    if (!d || !this.#checkInvite(secret)) return { error: 'invite' };
    const removed = this.#linkOf(userId);
    if (removed) {
      // Removed and invited again: back as before, with their entries.
      d.g.members.find((m) => m.id === removed).archived = false;
      this.#profile(d.g, removed, user);
      this.revoke([secret]);
      this.#save(d.g, ++d.version);
      return { group: this.#view(d.g, d.version, removed) };
    }
    let id = memberId;
    if (id) {
      const m = d.g.members.find((x) => x.id === id && !x.archived);
      if (!m || this.sql.exec('SELECT 1 FROM links WHERE member_id = ?', id).toArray().length) return { error: 'taken' };
    } else {
      try {
        apply(d.g, { id: newId, at: new Date().toISOString(), type: 'member.add', member: { id: newId, name } }, null);
      } catch (err) {
        if (err instanceof OpError) return { error: 'name' };
        throw err;
      }
      id = newId;
      this.#save(d.g, ++d.version);
    }
    this.sql.exec('INSERT INTO links VALUES (?, ?)', id, userId);
    this.#profile(d.g, id, user);
    this.revoke([secret]);
    this.#save(d.g, ++d.version);
    return { group: this.#view(d.g, d.version, id) };
  }
}
