// Push notifications: what to tell whom about a change, and sending it to every device they allowed.
import { formatMoney } from '../public/js/core/money.js';
import { send, vapidAuth } from './push.js';

/**
 * The messages for entries added, changed, deleted or restored (events from Group.ops): to each member concerned, in their own words.
 * `g`: the group as returned to the one who made the change (`g.me` is them).
 */
export function entryMessages(g, events) {
  const name = (id) => g.members.find((m) => m.id === id)?.name ?? '';
  const out = [];
  for (const { kind, entry: e, old, users } of events) {
    const amount = formatMoney(e.amount, e.currency);
    for (const { memberId, userId } of users) {
      let body;
      if (kind !== 'add') body = changeText(name(g.me), kind, e, old);
      else if (e.type === 'expense') body = `${name(g.me)} hat „${e.title}“ hinzugefügt · ${amount}`;
      else {
        const to = Object.keys(e.shares)[0];
        if (memberId === to) body = `${name(e.paidBy)} hat dir ${amount} gezahlt`;
        else body = `${name(g.me)} hat deine Zahlung über ${amount} eingetragen`;
      }
      out.push({ userId, message: { title: g.name, body, url: kind === 'add' ? `/g/${g.id}` : `/g/${g.id}/a/${e.id}`, tag: `e-${e.id}` } });
    }
  }
  return out;
}

/** "Ben hat „Hostel“ geändert · 20,00 € → 200,00 €" */
function changeText(who, kind, e, old) {
  const what = e.type === 'expense' ? `„${e.title}“` : 'eine Zahlung';
  const amount = formatMoney(e.amount, e.currency);
  const before = kind === 'edit' ? formatMoney(old.amount, old.currency) : amount;
  const verb = { edit: 'geändert', delete: 'gelöscht', restore: 'wiederhergestellt' }[kind];
  return `${who} hat ${what} ${verb} · ${before === amount ? amount : `${before} → ${amount}`}`;
}

/**
 * Sends each { userId, message } to the user's devices, unless they muted `groupId`. Subscriptions the push service
 * says have ended are dropped. Run by the Accounts object (Accounts.notify): encrypting costs about 1 ms of CPU per
 * device, too much for a Worker on the free plan (10 ms). Never throws.
 */
export async function deliver(accounts, origin, groupId, items) {
  try {
    if (!items.length) return;
    const vapid = await accounts.vapid();
    const auths = new Map(); // one signed header per push service
    const auth = (endpoint) => {
      const service = new URL(endpoint).origin;
      if (!auths.has(service)) auths.set(service, vapidAuth(endpoint, vapid, origin));
      return auths.get(service);
    };
    const gone = [];
    await Promise.all(
      items.map(async ({ userId, message }) => {
        const subs = await accounts.pushTargets([userId], groupId);
        const results = await Promise.all(subs.map(async (s) => send(s, message, await auth(s.endpoint))));
        results.forEach((r, i) => r === 'gone' && gone.push(subs[i].endpoint));
      }),
    );
    if (gone.length) await accounts.dropSubs(gone);
  } catch (err) {
    console.error('push', err);
  }
}
