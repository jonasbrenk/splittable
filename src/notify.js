// Push notifications: what to tell whom about a change, and sending it to every device they allowed.
import { formatMoney } from '../public/js/core/money.js';
import { send } from './push.js';

/**
 * The messages for new entries (events from Group.ops): to each member concerned, in their own words.
 * `g`: the group as returned to the one who made the change (`g.me` is them).
 */
export function entryMessages(g, events) {
  const name = (id) => g.members.find((m) => m.id === id)?.name ?? '';
  const out = [];
  for (const { entry: e, users } of events) {
    const amount = formatMoney(e.amount, e.currency);
    for (const { memberId, userId } of users) {
      let body;
      if (e.type === 'expense') body = `${name(g.me)} hat „${e.title}“ hinzugefügt · ${amount}`;
      else {
        const to = Object.keys(e.shares)[0];
        if (memberId === to) body = `${name(e.paidBy)} hat dir ${amount} gezahlt`;
        else body = `${name(g.me)} hat deine Zahlung über ${amount} eingetragen`;
      }
      out.push({ userId, message: { title: g.name, body, url: `/g/${g.id}`, tag: `e-${e.id}` } });
    }
  }
  return out;
}

/**
 * Sends each { userId, message } to the user's devices, unless they muted `groupId`. Subscriptions the push service
 * says have ended are dropped. Never throws (runs after the response, see ctx.waitUntil).
 */
export async function deliver(accounts, origin, groupId, items) {
  try {
    if (!items.length) return;
    const vapid = await accounts.vapid();
    const gone = [];
    await Promise.all(
      items.map(async ({ userId, message }) => {
        const subs = await accounts.pushTargets([userId], groupId);
        const results = await Promise.all(subs.map((s) => send(s, message, vapid, origin)));
        results.forEach((r, i) => r === 'gone' && gone.push(subs[i].endpoint));
      }),
    );
    if (gone.length) await accounts.dropSubs(gone);
  } catch (err) {
    console.error('push', err);
  }
}
