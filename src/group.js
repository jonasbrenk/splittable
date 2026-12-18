// One Durable Object per group: the group document, who (which account) is which member,
// applied op ids (so retries are harmless), photos, and the secret invite link.
import { DurableObject } from 'cloudflare:workers';
import { apply, newGroup, OpError } from '../public/js/core/ops.js';
import { randomId, randomToken, same } from './crypto.js';

const DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/s;

export class Group extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS doc (k TEXT PRIMARY KEY, json TEXT NOT NULL, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS links (member_id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS invite (k TEXT PRIMARY KEY, secret TEXT NOT NULL);
    `);
  }

  #load() {
    const r = this.sql.exec("SELECT json, version FROM doc WHERE k = 'g'").toArray()[0];
    return r ? { g: JSON.parse(r.json), version: r.version } : null;
  }

  #save(g, version) {
    this.sql.exec("INSERT OR REPLACE INTO doc VALUES ('g', ?, ?)", JSON.stringify(g), version);
  }

  #memberOf(userId) {
    return this.sql.exec('SELECT member_id FROM links WHERE user_id = ?', userId).toArray()[0]?.member_id ?? null;
  }

  /** A member with an account is called by the account's name, in every group (not renamed by others). */
  #named(g, memberId, name) {
    const m = g.members.find((x) => x.id === memberId);
    const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, 40) : '';
    if (!m || !n || m.name === n) return false;
    m.name = n;
    return true;
  }

  #view(g, version, me) {
    const claimed = new Set(this.sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id));
    return { ...g, members: g.members.map((m) => ({ ...m, claimed: claimed.has(m.id) })), me, version };
  }

  /** Moves data-URL photos out of the document into the photos table. */
  #storePhotos(gid, value) {
    const m = typeof value === 'string' && value.match(DATA_URL);
    if (!m) return value;
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bytes.length > 1_800_000) throw new OpError('photo size');
    const id = randomId();
    this.sql.exec('INSERT INTO photos VALUES (?, ?, ?)', id, m[1], bytes);
    return `/api/groups/${gid}/photos/${id}`;
  }

  create({ group, userId, meId, userName }) {
    if (this.#load()) return { error: 'exists' };
    const g = newGroup(group);
    if (!g.members.some((m) => m.id === meId)) return { error: 'me' };
    this.#named(g, meId, userName);
    g.photo = this.#storePhotos(g.id, g.photo);
    this.sql.exec('INSERT INTO links VALUES (?, ?)', meId, userId);
    this.#save(g, 1);
    return { group: this.#view(g, 1, meId) };
  }

  get(userId) {
    const d = this.#load();
    const me = d && this.#memberOf(userId);
    return me ? this.#view(d.g, d.version, me) : null;
  }

  /** The group's version for a member; with `userName`, their name in the group follows their account first. */
  version(userId, userName) {
    const d = this.#load();
    const me = d && this.#memberOf(userId);
    if (!me) return null;
    if (this.#named(d.g, me, userName)) this.#save(d.g, ++d.version);
    return d.version;
  }

  /** Applies ops in order. Already-applied ids are skipped; invalid ops are rejected individually. */
  ops(userId, ops) {
    const d = this.#load();
    const me = d && this.#memberOf(userId);
    if (!me) return { error: 'forbidden' };
    const rejected = [];
    let changed = false;
    this.ctx.storage.transactionSync(() => {
      for (const raw of ops.slice(0, 200)) {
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
          if (op.patch && 'photo' in op.patch) op.patch = { ...op.patch, photo: this.#storePhotos(d.g.id, op.patch.photo) };
          if (op.input && op.input.photo) op.input = { ...op.input, photo: this.#storePhotos(d.g.id, op.input.photo) };
          apply(trial, op, me, true); // strict: every rate set (index.js puts them in)
          d.g = trial;
          changed = true;
          this.sql.exec('INSERT INTO ops VALUES (?, ?)', op.id, now.getTime());
        } catch (err) {
          if (!(err instanceof OpError)) throw err;
          rejected.push(op.id);
          this.sql.exec('INSERT INTO ops VALUES (?, ?)', op.id, now.getTime());
        }
      }
      if (changed) this.#save(d.g, ++d.version);
    });
    return { group: this.#view(d.g, d.version, me), rejected };
  }

  /** Deletes the group for everyone. Any member may do it. Returns false if not a member. */
  destroy(userId) {
    if (!this.#memberOf(userId)) return false;
    this.ctx.storage.transactionSync(() => {
      for (const t of ['doc', 'links', 'ops', 'photos', 'invite']) this.sql.exec(`DELETE FROM ${t}`);
    });
    return true;
  }

  photo(userId, id) {
    if (!this.#memberOf(userId)) return null;
    const r = this.sql.exec('SELECT mime, data FROM photos WHERE id = ?', id).toArray()[0];
    return r ? { mime: r.mime, data: r.data } : null;
  }

  invite(userId) {
    if (!this.#memberOf(userId)) return null;
    let secret = this.sql.exec("SELECT secret FROM invite WHERE k = 'i'").toArray()[0]?.secret;
    if (!secret) {
      secret = randomToken(18);
      this.sql.exec("INSERT INTO invite VALUES ('i', ?)", secret);
    }
    return secret;
  }

  #checkInvite(secret) {
    const s = this.sql.exec("SELECT secret FROM invite WHERE k = 'i'").toArray()[0]?.secret;
    return !!s && same(s, secret);
  }

  /** What someone with the invite link sees before joining. */
  preview(secret, userId) {
    const d = this.#load();
    if (!d || !this.#checkInvite(secret)) return null;
    const claimed = new Set(this.sql.exec('SELECT member_id FROM links').toArray().map((r) => r.member_id));
    return {
      id: d.g.id,
      name: d.g.name,
      emoji: d.g.emoji,
      color: d.g.color,
      member: !!this.#memberOf(userId),
      members: d.g.members.filter((m) => !m.archived).map((m) => ({ id: m.id, name: m.name, claimed: claimed.has(m.id) })),
    };
  }

  /** Joins as an existing, unclaimed member, or as a new member with `name`. */
  join(secret, userId, { memberId, name, newId, userName }) {
    const d = this.#load();
    if (!d || !this.#checkInvite(secret)) return { error: 'invite' };
    const me = this.#memberOf(userId);
    if (me) return { group: this.#view(d.g, d.version, me) };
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
    this.#named(d.g, id, userName);
    this.#save(d.g, ++d.version);
    return { group: this.#view(d.g, d.version, id) };
  }
}
