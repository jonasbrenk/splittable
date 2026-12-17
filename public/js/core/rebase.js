// Changing the currency of a group that already has entries. Pure functions, no DOM.
//
// Nothing is converted from the old group currency. Every expense is booked again from its own amount and currency
// at the rate of its own date, as if the group had used the new currency from the start. A payment that settled someone
// completely still does, to the cent; one paid in the new currency counts exactly that; any other settles the same share
// of the debt as it did when it was made.
import { buildExpense } from './expense.js';

/** Currencies per date whose rate into `to` a change needs: { 'YYYY-MM-DD': ['PEN', …] }. */
export function ratesNeeded(g, to) {
  const out = {};
  for (const e of g.expenses) {
    if (e.currency === to) continue;
    const list = (out[e.date] ??= []);
    if (!list.includes(e.currency)) list.push(e.currency);
  }
  return out;
}

const rateOf = (rates, e, to) => {
  if (e.currency === to) return 1;
  const r = rates?.[e.date]?.[e.currency];
  if (!(typeof r === 'number' && r > 0 && r < 1e7)) throw new Error(`rate ${e.date} ${e.currency}`);
  return r;
};

/**
 * The group's entries booked in `to`. `rates`: { date: { CUR: units of `to` per 1 CUR } } for every pair from
 * ratesNeeded. Entries keep their order, ids, amounts, currencies, dates and people. Throws when a rate is missing.
 */
export function rebase(g, to, rates) {
  const old = {};
  const next = {};
  const add = (bal, e) => {
    bal[e.paidBy] = (bal[e.paidBy] ?? 0) + e.base;
    for (const [id, c] of Object.entries(e.shares)) bal[id] = (bal[id] ?? 0) - c;
  };
  // In the order they were entered: what the balances were when a payment was made.
  return g.expenses.map(({ pending, ...e }) => {
    const rate = rateOf(rates, e, to);
    let n;
    if (e.type === 'expense') {
      const b = buildExpense({ ...e, rate }, to);
      n = { ...e, rate: b.rate, base: b.base, shares: b.shares };
    } else {
      const recv = Object.keys(e.shares)[0];
      let base = Math.round(e.amount * rate);
      if (!e.deleted && !pending) {
        const owed = -(old[e.paidBy] ?? 0); // what the payer owed before (old currency)
        const due = old[recv] ?? 0; // what the receiver had to get
        const owedNow = -(next[e.paidBy] ?? 0);
        const dueNow = next[recv] ?? 0;
        if (owed > 0 && e.base === owed && owedNow > 0) base = owedNow; // settled the payer: still does
        else if (due > 0 && e.base === due && dueNow > 0) base = dueNow; // settled the receiver: still does
        else if (e.currency === to) base = e.amount; // paid in the new currency: exactly that
        else if (owed > 0 && e.base < owed && owedNow > 0) base = Math.round((owedNow * e.base) / owed); // same share
        else if (due > 0 && e.base < due && dueNow > 0) base = Math.round((dueNow * e.base) / due);
      }
      base = Math.max(1, base);
      n = { ...e, rate: e.currency === to && base === e.amount ? 1 : Number((base / e.amount).toPrecision(6)), base, shares: { [recv]: base } };
    }
    if (!e.deleted && !pending) {
      add(old, e);
      add(next, n);
    }
    return n;
  });
}
