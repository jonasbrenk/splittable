// Changing the currency of a group that already has entries. Pure functions, no DOM.
//
// The result depends only on the entries themselves (amount, currency, date, order, people) and the new currency,
// never on what the group was booked in before: changing back and forth always gives exactly the same amounts.
// - Every expense and payment counts at the rate table it was booked with: the one of its date, or for an entry made
//   on its own day the newest one then (`rateDate`, see src/rates.js), so later tables never change it.
// - A payment that settled a debt still settles it: one made with "alles ausgeglichen" (`full`) pays exactly the
//   open amount between the two; one in another currency than the new one that comes within 3 % (at least 0,50 €)
//   of what the payer owed, the receiver was owed, or the open amount between the two, counts as exactly that
//   (rates move a little in between). One in the new currency counts exactly what was paid.
// - Who was at 0 before stays at 0, and who was removed from the group is always at 0. With debts shown person by
//   person, also per pair: who owed someone nothing still owes them nothing, and nobody owes a removed member.
import { buildExpense } from './expense.js';
import { balances, transfers } from './balances.js';

const NEAR = 0.03; // share of the payment
const NEAR_EUR = 50; // cents, at least

// The rate table an entry counts by: the one it was booked with (for today's entries often an older one, rateDate).
const day = (e) => e.rateDate ?? e.date;

/** Currencies per date whose rate into `to` a change needs: { 'YYYY-MM-DD': ['PEN', …] }. */
export function ratesNeeded(g, to) {
  const out = {};
  const add = (date, cur) => {
    const list = (out[date] ??= []);
    if (!list.includes(cur)) list.push(cur);
  };
  for (const e of g.expenses) {
    if (e.currency !== to) add(day(e), e.currency);
    if (e.type === 'payment' && to !== 'EUR') add(day(e), 'EUR'); // for the 0,50 €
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
 * ratesNeeded. `tables`: { date: date of the table used } where that day's own table was not out yet (today's, or a
 * future date): such an entry keeps counting by that table from then on (rateDate), so no later change drifts.
 * Entries keep their order, ids, amounts, currencies, dates and people. Throws when a rate is missing.
 */
export function rebase(g, to, rates, tables = {}) {
  const out = [];
  const bal = Object.fromEntries(g.members.map((m) => [m.id, 0]));
  const add = (e, sign = 1) => {
    bal[e.paidBy] = (bal[e.paidBy] ?? 0) + sign * e.base;
    for (const [id, c] of Object.entries(e.shares)) bal[id] = (bal[id] ?? 0) - sign * c;
  };
  // In the order they were entered: the balances as they were when a payment was made.
  for (const { pending, ...raw } of g.expenses) {
    const when = day(raw); // as asked for in ratesNeeded
    // Converted with another day's table (its own not out yet): counts by that one from now on.
    const e = raw.currency !== to && !raw.rateDate && tables[when] ? { ...raw, rateDate: tables[when] } : raw;
    const rate = rateOf(rates, when, e.currency, to);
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
          const near = Math.max(Math.round(base * NEAR), Math.round(NEAR_EUR * rateOf(rates, when, 'EUR', to)));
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
  // With debts shown person by person: who owed whom nothing before still owes nothing, and nobody owes a removed
  // member or is owed by one. A leftover from the rates goes into their last payment, or else last expense together.
  const was = pairs(g.expenses);
  const gone = new Set(g.members.filter((m) => m.archived).map((m) => m.id));
  const ids = g.simplify === false ? g.members.map((m) => m.id).sort() : [];
  const fixed = new Set();
  for (const a of ids) {
    for (const b of ids) {
      if (a < b && (gone.has(a) || gone.has(b) || !was.get(key(a, b)))) fixed.add(key(a, b));
    }
  }
  for (const k of fixed) settlePair(out, k, add, to);
  // Who was at 0 before (and whoever was removed) is at 0 afterwards, without touching the pairs above.
  const before = balances(g);
  const keep = new Set(g.members.filter((m) => gone.has(m.id) || before[m.id] === 0).map((m) => m.id));
  for (let round = 0; round < 3; round++) {
    for (const id of [...keep].sort()) {
      if (bal[id]) settleAt(out, id, bal, keep, fixed, add, to);
    }
  }
  return out;
}

const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Per pair "a|b" (a < b): cents a owes b (negative: b owes a), from the live entries. */
function pairs(entries) {
  const m = new Map();
  for (const e of entries) {
    if (e.deleted) continue;
    for (const [id, c] of Object.entries(e.shares)) {
      if (id === e.paidBy) continue;
      const k = key(id, e.paidBy);
      m.set(k, (m.get(k) ?? 0) + (id < e.paidBy ? c : -c));
    }
  }
  return m;
}

/** Brings what one of the pair owes the other to 0, changing only that pair. */
function settlePair(out, k, add, to) {
  const [a, b] = k.split('|');
  let d = pairs(out).get(k) ?? 0; // a owes b
  if (!d) return;
  const [x, y] = d > 0 ? [a, b] : [b, a]; // x owes y
  d = Math.abs(d);
  for (let i = out.length - 1; i >= 0; i--) {
    const e = out[i];
    if (e.deleted) continue;
    let n = null;
    if (e.type === 'payment') {
      const recv = recvOf(e);
      if (e.paidBy === x && recv === y) n = payment(e, e.base + d, to);
      else if (e.paidBy === y && recv === x && e.base - d >= 0) n = payment(e, e.base - d, to);
    } else if (e.paidBy === y && (e.shares[x] ?? 0) >= d && y in e.shares) {
      n = { ...e, shares: { ...e.shares, [x]: e.shares[x] - d, [y]: e.shares[y] + d } };
    } else if (e.paidBy === x && (e.shares[x] ?? 0) >= d && y in e.shares) {
      n = { ...e, shares: { ...e.shares, [x]: e.shares[x] - d, [y]: e.shares[y] + d } };
    }
    if (n) {
      add(e, -1);
      out[i] = n;
      add(n);
      return;
    }
  }
}

/** Moves `id`'s leftover `bal[id]` to someone else through their last entry, leaving the fixed pairs as they are. */
function settleAt(out, id, bal, keep, fixed, add, to) {
  const r = bal[id]; // > 0: is owed r
  const live = out.map((e, i) => [e, i]).filter(([e]) => !e.deleted).reverse();
  const free = (...ps) => ps.every(([p, q]) => p === q || !fixed.has(key(p, q)));
  const options = [];
  for (const [e, i] of live) {
    if (e.type === 'payment') {
      const recv = recvOf(e);
      if (e.paidBy !== id && recv !== id) continue;
      const base = e.paidBy === id ? e.base - r : e.base + r;
      if (base >= 0 && free([e.paidBy, recv])) options.push({ i, other: e.paidBy === id ? recv : e.paidBy, make: () => payment(e, base, to) });
    } else if (id in e.shares) {
      // r > 0: their share grows by r, another's shrinks by r (and the other way round)
      const others = Object.entries(e.shares)
        .filter(([o, c]) => o !== id && c - r >= 0 && free([id, e.paidBy], [o, e.paidBy]))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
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
