// Changing the currency of a group that already has entries. Pure functions, no DOM.
//
// The result depends only on the entries themselves (amount, currency, date, order, people) and the new currency,
// never on what the group was booked in before: changing back and forth always gives exactly the same amounts.
// - Every expense and payment counts at the rate of its own date.
// - A payment that settled a debt still settles it: one made with "alles ausgeglichen" (`full`) pays exactly the
//   open amount between the two; one in another currency than the new one that comes within 3 % (at least 0,50 €)
//   of what the payer owed, the receiver was owed, or the open amount between the two, counts as exactly that
//   (rates move a little in between). One in the new currency counts exactly what was paid.
// - Who was at 0 before stays at 0, and who was removed from the group is always at 0.
import { buildExpense } from './expense.js';
import { balances, transfers } from './balances.js';

const NEAR = 0.03; // share of the payment
const NEAR_EUR = 50; // cents, at least

/** Currencies per date whose rate into `to` a change needs: { 'YYYY-MM-DD': ['PEN', …] }. */
export function ratesNeeded(g, to) {
  const out = {};
  const add = (date, cur) => {
    const list = (out[date] ??= []);
    if (!list.includes(cur)) list.push(cur);
  };
  for (const e of g.expenses) {
    if (e.currency !== to) add(e.date, e.currency);
    if (e.type === 'payment' && to !== 'EUR') add(e.date, 'EUR'); // for the 0,50 €
  }
  return out;
}

const rateOf = (rates, date, cur, to) => {
  if (cur === to) return 1;
  const r = rates?.[date]?.[cur];
  if (!(typeof r === 'number' && r > 0 && r < 1e7)) throw new Error(`rate ${date} ${cur}`);
  return r;
};

const recvOf = (e) => Object.keys(e.shares)[0];
const payment = (e, base, to) => ({
  ...e,
  rate: e.currency === to && base === e.amount ? 1 : Number((base / e.amount).toPrecision(6)),
  base,
  shares: { [recvOf(e)]: base },
});

/**
 * The group's entries booked in `to`. `rates`: { date: { CUR: units of `to` per 1 CUR } } for every pair from
 * ratesNeeded. Entries keep their order, ids, amounts, currencies, dates and people. Throws when a rate is missing.
 */
export function rebase(g, to, rates) {
  const out = [];
  const bal = Object.fromEntries(g.members.map((m) => [m.id, 0]));
  const add = (e, sign = 1) => {
    bal[e.paidBy] = (bal[e.paidBy] ?? 0) + sign * e.base;
    for (const [id, c] of Object.entries(e.shares)) bal[id] = (bal[id] ?? 0) - sign * c;
  };
  // In the order they were entered: the balances as they were when a payment was made.
  for (const { pending, ...e } of g.expenses) {
    const rate = rateOf(rates, e.date, e.currency, to);
    let n;
    if (e.type === 'expense') {
      const b = buildExpense({ ...e, rate }, to);
      n = { ...e, rate: b.rate, base: b.base, shares: b.shares };
    } else {
      let base = Math.round(e.amount * rate);
      if (!e.deleted) {
        const recv = recvOf(e);
        const open = transfers({ ...g, expenses: out }).find((t) => t.from === e.paidBy && t.to === recv)?.amount;
        if (e.full && open) base = open;
        else if (e.currency !== to) {
          // Paid in another currency: rates moved between the debt and the payment.
          const near = Math.max(Math.round(base * NEAR), Math.round(NEAR_EUR * rateOf(rates, e.date, 'EUR', to)));
          const settled = [open, -bal[e.paidBy], bal[recv]].filter((c) => c > 0); // never to 0: a payment was made
          const best = settled.sort((a, b) => Math.abs(a - base) - Math.abs(b - base))[0];
          if (best !== undefined && Math.abs(best - base) <= near) base = best;
        }
      }
      n = payment(e, base, to);
    }
    out.push(n);
    if (!n.deleted) add(n);
  }
  // Who was at 0 before (and whoever was removed from the group) is at 0 afterwards. A leftover from the rates goes
  // to the other side of their last payment, or else of their last expense (another member's share).
  const before = balances(g);
  const keep = new Set(g.members.filter((m) => m.archived || before[m.id] === 0).map((m) => m.id));
  for (let round = 0; round < 3; round++) {
    for (const id of [...keep].sort()) {
      if (bal[id]) settleAt(out, id, bal, keep, add, to);
    }
  }
  return out;
}

/** Moves `id`'s leftover `bal[id]` to someone else through their last entry (preferring someone not kept at 0). */
function settleAt(out, id, bal, keep, add, to) {
  const r = bal[id]; // > 0: is owed r
  const live = out.map((e, i) => [e, i]).filter(([e]) => !e.deleted).reverse();
  const options = [];
  for (const [e, i] of live) {
    if (e.type === 'payment') {
      const recv = recvOf(e);
      if (e.paidBy !== id && recv !== id) continue;
      const base = e.paidBy === id ? e.base - r : e.base + r;
      if (base >= 0) options.push({ i, other: e.paidBy === id ? recv : e.paidBy, make: () => payment(e, base, to) });
    } else if (id in e.shares) {
      // r > 0: their share grows by r, another's shrinks by r (and the other way round)
      const others = Object.entries(e.shares).filter(([o, c]) => o !== id && c - r >= 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      if (others.length && e.shares[id] + r >= 0) {
        const [o, c] = others[0];
        options.push({ i, other: o, make: () => ({ ...e, shares: { ...e.shares, [id]: e.shares[id] + r, [o]: c - r } }) });
      }
    }
  }
  const pick = options.find((x) => !keep.has(x.other)) ?? options[0];
  if (!pick) return;
  add(out[pick.i], -1);
  out[pick.i] = pick.make();
  add(out[pick.i]);
}
