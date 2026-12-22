// Accounts Durable Object (one instance): users, sessions, group memberships, login rate limits.
// Password hashing runs here because Durable Objects have enough CPU time for it.
import { DurableObject } from 'cloudflare:workers';
import { hashPassword, plainCode, randomId, randomToken, recoveryCode, same, sha256 } from './crypto.js';
import { vapidKeys } from './push.js';
import { deliver } from './notify.js';

const DAY = 86_400_000;
const SESSION_DAYS = 365;
const LIMITS = { login: [10, 15 * 60_000], recover: [10, 15 * 60_000], register: [20, 60 * 60_000], invite: [30, DAY] };
const MAX_PENDING = 30; // open invitations per e-mail address
const INVITE_DAYS = 90; // open invitations by e-mail; as in group.js
const secretOf = (token) => token.slice(token.indexOf('.') + 1);
const DUMMY = { salt: '00'.repeat(16), iterations: 100_000 };

export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email_hash TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL,
        pw_salt TEXT NOT NULL, pw_iter INTEGER NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS sessions_seen ON sessions(seen);
      CREATE TABLE IF NOT EXISTS memberships (user_id TEXT NOT NULL, group_id TEXT NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY (user_id, group_id));
      -- Groups someone was in: they still hold the account's link, which goes when the account is deleted.
      CREATE TABLE IF NOT EXISTS former (user_id TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY (user_id, group_id));
      CREATE TABLE IF NOT EXISTS attempts (key TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS attempts_key ON attempts(key, at);
      -- Invitations by e-mail: kept under the address's hash, so they also wait for someone who registers later.
      CREATE TABLE IF NOT EXISTS invitations (id TEXT PRIMARY KEY, email_hash TEXT NOT NULL, group_id TEXT NOT NULL,
        token TEXT NOT NULL, member_id TEXT, member_name TEXT, from_name TEXT NOT NULL, group_name TEXT NOT NULL,
        emoji TEXT, color TEXT, created INTEGER NOT NULL, UNIQUE (email_hash, group_id));
      -- Push: one subscription per device (endpoint), groups a user has muted, and our VAPID key pair.
      CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);
      -- The session a device's subscription belongs to: it ends with it. Own table: older code keeps working.
      CREATE TABLE IF NOT EXISTS push_session (endpoint TEXT PRIMARY KEY, session TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS push_mute (user_id TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY (user_id, group_id));
      -- Devices an account has signed in on (a cookie of their own): not locked out when others try its password.
      CREATE TABLE IF NOT EXISTS devices (token_hash TEXT NOT NULL, user_id TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (token_hash, user_id));
      -- For a forgotten password: one code per account, used once.
      CREATE TABLE IF NOT EXISTS recovery (user_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      -- How to pay someone back (shown to the members of their groups). Own table: older code keeps working.
      CREATE TABLE IF NOT EXISTS user_pay (user_id TEXT PRIMARY KEY, paypal TEXT, iban TEXT);
    `);
    if (!this.sql.exec('PRAGMA table_info(sessions)').toArray().some((c) => c.name === 'remember')) {
      this.sql.exec('ALTER TABLE sessions ADD COLUMN remember INTEGER NOT NULL DEFAULT 1');
    }
  }

  /** Counts an attempt; false when over the limit (those are not counted: the limit ends by itself). */
  #allow(kind, keys) {
    const [max, window] = LIMITS[kind];
    const now = Date.now();
    this.sql.exec('DELETE FROM attempts WHERE at < ?', now - DAY);
    const all = keys.map((k) => `${kind}:${k}`);
    if (all.some((key) => this.sql.exec('SELECT COUNT(*) AS n FROM attempts WHERE key = ? AND at > ?', key, now - window).one().n >= max)) return false;
    for (const key of all) this.sql.exec('INSERT INTO attempts (key, at) VALUES (?, ?)', key, now);
    return true;
  }

  /** This device has signed in to the account: the token for its cookie (the one it has, `deviceHash`, stays: null). */
  async trust(userId, deviceHash = null) {
    const known = deviceHash && this.sql.exec('SELECT 1 FROM devices WHERE token_hash = ?', deviceHash).toArray().length;
    const token = known ? null : randomToken();
    const hash = known ? deviceHash : await sha256(token);
    const now = Date.now();
    this.sql.exec('INSERT OR REPLACE INTO devices VALUES (?, ?, ?)', hash, userId, now);
    this.sql.exec('DELETE FROM devices WHERE seen < ?', now - SESSION_DAYS * DAY);
    this.sql.exec('DELETE FROM devices WHERE user_id = ? AND token_hash NOT IN (SELECT token_hash FROM devices WHERE user_id = ? ORDER BY seen DESC, rowid DESC LIMIT 20)', userId, userId);
    return token;
  }

  #session(userId, remember) {
    const token = randomToken();
    return sha256(token).then((h) => {
      const now = Date.now();
      // Expired ones (any account's) go now: one not used again would otherwise stay forever.
      this.sql.exec('DELETE FROM sessions WHERE seen < ? OR (remember = 0 AND seen < ?)', now - SESSION_DAYS * DAY, now - 2 * DAY);
      this.#endPush();
      this.sql.exec('INSERT INTO sessions (token_hash, user_id, created, seen, remember) VALUES (?, ?, ?, ?, ?)', h, userId, now, now, remember ? 1 : 0);
      return token;
    });
  }

  #user(id) {
    const u = this.sql.exec('SELECT u.id, u.name, p.paypal, p.iban FROM users u LEFT JOIN user_pay p ON p.user_id = u.id WHERE u.id = ?', id).toArray()[0];
    if (!u) return null;
    const muted = this.sql.exec('SELECT group_id FROM push_mute WHERE user_id = ?', id).toArray().map((r) => r.group_id);
    return { id: u.id, name: u.name, paypal: u.paypal ?? null, iban: u.iban ?? null, muted, recovery: this.hasRecovery(id) };
  }

  async register({ emailHash, password, name, ip, remember }) {
    if (!this.#allow('register', [ip])) return { error: 'limit' };
    if (this.sql.exec('SELECT 1 FROM users WHERE email_hash = ?', emailHash).toArray().length) return { error: 'taken' };
    const pw = await hashPassword(password);
    const id = randomId();
    this.sql.exec('INSERT INTO users (id, email_hash, pw_hash, pw_salt, pw_iter, name, created) VALUES (?, ?, ?, ?, ?, ?, ?)', id, emailHash, pw.hash, pw.salt, pw.iterations, name, Date.now());
    return { user: this.#user(id), token: await this.#session(id, remember) };
  }

  async login({ emailHash, password, ip, remember, deviceHash = null }) {
    const row = this.sql.exec('SELECT * FROM users WHERE email_hash = ?', emailHash).toArray()[0];
    // A device the account has signed in on has a limit of its own, so nobody can lock its owner out by wrong tries.
    const known = row && deviceHash && this.sql.exec('SELECT 1 FROM devices WHERE token_hash = ? AND user_id = ?', deviceHash, row.id).toArray().length;
    if (!this.#allow('login', known ? [`${deviceHash}:${row.id}`] : [ip, emailHash])) return { error: 'limit' };
    // Same work for unknown e-mails, so timing does not reveal which addresses exist.
    const pw = await hashPassword(password, row?.pw_salt ?? DUMMY.salt, row?.pw_iter ?? DUMMY.iterations);
    if (!row || !same(pw.hash, row.pw_hash)) return { error: 'wrong' };
    return { user: this.#user(row.id), token: await this.#session(row.id, remember) };
  }

  /** User for a session token hash; refreshes the sliding expiry at most once a day. */
  session(tokenHash) {
    const s = this.sql.exec('SELECT * FROM sessions WHERE token_hash = ?', tokenHash).toArray()[0];
    if (!s) return null;
    const now = Date.now();
    // Not remembered: the cookie ends with the app; the server side expires after 2 days without use.
    if (now - s.seen > (s.remember ? SESSION_DAYS : 2) * DAY) {
      this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
      this.#endPush();
      return null;
    }
    const refresh = now - s.seen > DAY;
    if (refresh) this.sql.exec('UPDATE sessions SET seen = ? WHERE token_hash = ?', now, tokenHash);
    const user = this.#user(s.user_id);
    return user && { user, refresh, remember: !!s.remember };
  }

  /** Devices whose session has ended get no more messages. */
  #endPush() {
    this.sql.exec('DELETE FROM push_subs WHERE endpoint IN (SELECT endpoint FROM push_session WHERE session NOT IN (SELECT token_hash FROM sessions))');
    this.sql.exec('DELETE FROM push_session WHERE endpoint NOT IN (SELECT endpoint FROM push_subs)');
  }

  logout(tokenHash) {
    this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    this.#endPush();
  }

  logoutAll(userId) {
    this.sql.exec('DELETE FROM sessions WHERE user_id = ?', userId);
    this.sql.exec('DELETE FROM push_subs WHERE user_id = ?', userId);
    this.sql.exec('DELETE FROM devices WHERE user_id = ?', userId);
    this.#endPush();
  }

  /** Name and payment details (`null`: none); only the fields given change. */
  update(userId, { name, paypal, iban }) {
    if (name !== undefined) this.sql.exec('UPDATE users SET name = ? WHERE id = ?', name, userId);
    if (paypal !== undefined || iban !== undefined) {
      this.sql.exec('INSERT OR IGNORE INTO user_pay (user_id) VALUES (?)', userId);
      if (paypal !== undefined) this.sql.exec('UPDATE user_pay SET paypal = ? WHERE user_id = ?', paypal, userId);
      if (iban !== undefined) this.sql.exec('UPDATE user_pay SET iban = ? WHERE user_id = ?', iban, userId);
    }
    return this.#user(userId);
  }

  /** The account's password, counted like signing in: 'ok', 'wrong' or 'limit'. */
  async checkPassword({ userId, password, ip }) {
    if (!this.#allow('login', [ip, userId])) return 'limit';
    const row = this.sql.exec('SELECT pw_hash, pw_salt, pw_iter FROM users WHERE id = ?', userId).toArray()[0];
    const check = row && (await hashPassword(password, row.pw_salt, row.pw_iter));
    return check && same(check.hash, row.pw_hash) ? 'ok' : 'wrong';
  }

  hasRecovery(userId) {
    return this.sql.exec('SELECT 1 FROM recovery WHERE user_id = ?', userId).toArray().length > 0;
  }

  /** A new recovery code (needs the password: whoever only has an open session must not get in for good). Replaces the last one. */
  async createRecovery({ userId, password, ip }) {
    const r = await this.checkPassword({ userId, password, ip });
    if (r !== 'ok') return { error: r };
    const code = recoveryCode();
    const hash = await sha256(plainCode(code));
    this.sql.exec('INSERT OR REPLACE INTO recovery VALUES (?, ?, ?)', userId, hash, Date.now());
    return { code, user: this.#user(userId) };
  }

  /** New password by recovery code: the code is used up, all devices are signed out, this one is signed in. */
  async recover({ emailHash, code, password, ip, remember }) {
    // Only per address: a limit per account would let others block it, and the code cannot be guessed.
    if (!this.#allow('recover', [ip])) return { error: 'limit' };
    const codeHash = await sha256(plainCode(code));
    const find = () => {
      const r = this.sql.exec('SELECT u.id, r.code_hash FROM users u JOIN recovery r ON r.user_id = u.id WHERE u.email_hash = ?', emailHash).toArray()[0];
      return r && same(r.code_hash, codeHash) ? r.id : null;
    };
    if (!find()) return { error: 'wrong' };
    const pw = await hashPassword(password);
    const id = find(); // again: used meanwhile?
    if (!id) return { error: 'wrong' };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM recovery WHERE user_id = ?', id);
      this.sql.exec('UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ? WHERE id = ?', pw.hash, pw.salt, pw.iterations, id);
      this.logoutAll(id);
    });
    return { user: this.#user(id), token: await this.#session(id, remember) };
  }

  /** New password; every other device is signed out (whoever knew the old one), and the recovery code ends (they may have made it). */
  async changePassword({ userId, old, password, ip, tokenHash, deviceHash = null }) {
    const r = await this.checkPassword({ userId, password: old, ip });
    if (r !== 'ok') return { error: r };
    const pw = await hashPassword(password);
    this.sql.exec('UPDATE users SET pw_hash = ?, pw_salt = ?, pw_iter = ? WHERE id = ?', pw.hash, pw.salt, pw.iterations, userId);
    this.sql.exec('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', userId, tokenHash);
    // Also devices not yet linked to a session (subscribed before 1.5.3); this one is linked again at its next start.
    this.sql.exec('DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_session)', userId);
    this.#endPush();
    this.sql.exec('DELETE FROM devices WHERE user_id = ? AND token_hash != ?', userId, deviceHash ?? '');
    this.sql.exec('DELETE FROM recovery WHERE user_id = ?', userId);
    return { user: this.#user(userId) };
  }

  /**
   * Deletes the account and everything kept for it: sessions, payment details, devices for push, settings, group
   * memberships, invitations to its address. (The groups forget it first: Group.forget.)
   */
  erase(userId) {
    const u = this.sql.exec('SELECT email_hash FROM users WHERE id = ?', userId).toArray()[0];
    if (!u) return;
    this.ctx.storage.transactionSync(() => {
      for (const t of ['sessions', 'user_pay', 'push_subs', 'push_mute', 'memberships', 'former', 'devices', 'recovery']) this.sql.exec(`DELETE FROM ${t} WHERE user_id = ?`, userId);
      this.#endPush();
      this.sql.exec('DELETE FROM invitations WHERE email_hash = ?', u.email_hash);
      this.sql.exec('DELETE FROM users WHERE id = ?', userId);
    });
  }

  addMembership(userId, groupId) {
    this.sql.exec('INSERT OR IGNORE INTO memberships VALUES (?, ?, ?)', userId, groupId, Date.now());
    this.sql.exec('DELETE FROM former WHERE user_id = ? AND group_id = ?', userId, groupId);
  }

  /** Removed from the group, or left it (they can be invited again). */
  dropMembership(userId, groupId) {
    this.sql.exec('DELETE FROM memberships WHERE user_id = ? AND group_id = ?', userId, groupId);
    this.sql.exec('INSERT OR IGNORE INTO former VALUES (?, ?)', userId, groupId);
  }

  /** Every group that knows the account: the ones it is in and was in. */
  allGroups(userId) {
    return this.sql.exec('SELECT group_id FROM memberships WHERE user_id = ? UNION SELECT group_id FROM former WHERE user_id = ?', userId, userId).toArray().map((r) => r.group_id);
  }

  /**
   * From a group stored by version 1.5.0 or older: who was in it (returned as `gone`: those whose account no longer
   * exists). Its open invitations all had the group's one link: each gets a secret of its own (`secrets`).
   */
  adoptGroup(groupId, userIds) {
    const gone = userIds.filter((id) => {
      if (!this.sql.exec('SELECT 1 FROM users WHERE id = ?', id).toArray().length) return true;
      this.dropMembership(id, groupId);
      return false;
    });
    const secrets = this.sql.exec('SELECT id FROM invitations WHERE group_id = ?', groupId).toArray().map(({ id }) => {
      const secret = randomToken(18);
      this.sql.exec('UPDATE invitations SET token = ? WHERE id = ?', `${groupId}.${secret}`, id);
      return secret;
    });
    return { gone, secrets };
  }

  // ---- invitations by e-mail ----

  /**
   * Records an invitation. Always "ok" for the caller, so nobody can find out which addresses have an account;
   * false only when over the rate limit. Otherwise { notify, unused }: the invited account to tell right away, if any,
   * and secrets that are not needed (any more), for the group to revoke.
   */
  invite({ fromId, emailHash, inv }) {
    if (!this.#allow('invite', [fromId])) return false;
    const target = this.sql.exec('SELECT id FROM users WHERE email_hash = ?', emailHash).toArray()[0];
    if (target?.id === fromId) return { notify: null, unused: [secretOf(inv.token)] }; // oneself
    if (target && this.sql.exec('SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?', target.id, inv.groupId).toArray().length) return { notify: null, unused: [secretOf(inv.token)] };
    // Not taken up within 90 days: gone (they may never register).
    this.sql.exec('DELETE FROM invitations WHERE created < ?', Date.now() - INVITE_DAYS * DAY);
    const pending = this.sql.exec('SELECT COUNT(*) AS n FROM invitations WHERE email_hash = ?', emailHash).one().n;
    if (pending >= MAX_PENDING) return { notify: null, unused: [secretOf(inv.token)] };
    const before = this.sql.exec('SELECT token FROM invitations WHERE email_hash = ? AND group_id = ?', emailHash, inv.groupId).toArray();
    this.sql.exec(
      `INSERT INTO invitations (id, email_hash, group_id, token, member_id, member_name, from_name, group_name, emoji, color, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (email_hash, group_id) DO UPDATE SET token = excluded.token, member_id = excluded.member_id,
         member_name = excluded.member_name, from_name = excluded.from_name, group_name = excluded.group_name,
         emoji = excluded.emoji, color = excluded.color, created = excluded.created`,
      randomId(), emailHash, inv.groupId, inv.token, inv.memberId, inv.memberName, inv.fromName, inv.groupName, inv.emoji, inv.color, Date.now(),
    );
    return { notify: target?.id ?? null, unused: before.map((r) => secretOf(r.token)) };
  }

  /** Open invitations for the user's address, newest first, without groups they are already in. */
  invitations(userId) {
    const u = this.sql.exec('SELECT email_hash FROM users WHERE id = ?', userId).toArray()[0];
    if (!u) return [];
    return this.sql
      .exec('SELECT * FROM invitations WHERE email_hash = ? AND created >= ? AND group_id NOT IN (SELECT group_id FROM memberships WHERE user_id = ?) ORDER BY created DESC', u.email_hash, Date.now() - INVITE_DAYS * DAY, userId)
      .toArray()
      .map((r) => ({
        id: r.id, groupId: r.group_id, token: r.token, memberId: r.member_id, memberName: r.member_name,
        fromName: r.from_name, groupName: r.group_name, emoji: r.emoji, color: r.color, at: r.created,
      }));
  }

  /** Removes one invitation of the user's (declined), or the one for a group (joined, or no longer in it). Returns [{ groupId, secret }] for the groups to revoke. */
  dropInvitation(userId, { id = null, groupId = null }) {
    const u = this.sql.exec('SELECT email_hash FROM users WHERE id = ?', userId).toArray()[0];
    if (!u) return [];
    const list = this.sql.exec('SELECT id, group_id, token FROM invitations WHERE email_hash = ? AND (id = ? OR group_id = ?)', u.email_hash, id, groupId).toArray();
    for (const r of list) this.sql.exec('DELETE FROM invitations WHERE id = ?', r.id);
    return list.map((r) => ({ groupId: r.group_id, secret: secretOf(r.token) }));
  }

  /** The group ended these invitations. */
  dropInvitations(groupId, secrets) {
    for (const s of secrets) this.sql.exec('DELETE FROM invitations WHERE group_id = ? AND token = ?', groupId, `${groupId}.${s}`);
  }

  removeGroup(groupId) {
    this.sql.exec('DELETE FROM memberships WHERE group_id = ?', groupId);
    this.sql.exec('DELETE FROM former WHERE group_id = ?', groupId);
    this.sql.exec('DELETE FROM invitations WHERE group_id = ?', groupId);
    this.sql.exec('DELETE FROM push_mute WHERE group_id = ?', groupId);
  }

  // ---- push ----

  /** Our VAPID key pair, made on first use. */
  async vapid() {
    const row = this.sql.exec("SELECT v FROM kv WHERE k = 'vapid'").toArray()[0];
    if (row) return JSON.parse(row.v);
    const keys = await vapidKeys();
    this.sql.exec("INSERT OR IGNORE INTO kv VALUES ('vapid', ?)", JSON.stringify(keys));
    return JSON.parse(this.sql.exec("SELECT v FROM kv WHERE k = 'vapid'").one().v);
  }

  /** A device's subscription now belongs to this user and session (also when someone else used the device before). */
  subscribe(userId, { endpoint, p256dh, auth }, session) {
    this.sql.exec('INSERT OR REPLACE INTO push_subs VALUES (?, ?, ?, ?, ?)', endpoint, userId, p256dh, auth, Date.now());
    this.sql.exec('INSERT OR REPLACE INTO push_session VALUES (?, ?)', endpoint, session);
    // At most 10 devices per account (the oldest goes).
    this.sql.exec('DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id = ? ORDER BY created DESC LIMIT 10)', userId, userId);
  }

  unsubscribe(userId, endpoint) {
    this.sql.exec('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?', endpoint, userId);
  }

  /** Subscriptions to notify about a group: of the given users, without those who muted it. */
  pushTargets(userIds, groupId) {
    const out = [];
    for (const id of new Set(userIds)) {
      if (groupId && this.sql.exec('SELECT 1 FROM push_mute WHERE user_id = ? AND group_id = ?', id, groupId).toArray().length) continue;
      out.push(...this.sql.exec('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id = ?', id).toArray());
    }
    return out;
  }

  /** Ended subscriptions (the push service said so). */
  dropSubs(endpoints) {
    for (const e of endpoints) this.sql.exec('DELETE FROM push_subs WHERE endpoint = ?', e);
  }

  /** Push messages ({ userId, message }) to the users' devices (see notify.js). */
  notify(origin, groupId, items) {
    return deliver(this, origin, groupId, items);
  }

  mute(userId, groupId, muted) {
    if (muted) this.sql.exec('INSERT OR IGNORE INTO push_mute VALUES (?, ?)', userId, groupId);
    else this.sql.exec('DELETE FROM push_mute WHERE user_id = ? AND group_id = ?', userId, groupId);
    return this.#user(userId);
  }

  groups(userId) {
    return this.sql.exec('SELECT group_id FROM memberships WHERE user_id = ? ORDER BY joined DESC', userId).toArray().map((r) => r.group_id);
  }
}
