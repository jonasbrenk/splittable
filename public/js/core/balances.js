// Balances, settle-up and statistics for a group. Pure functions, no DOM.
import { splitShares } from './split.js';

export const live = (group) => group.expenses.filter((e) => !e.deleted);

/** memberId → cents in base currency. Positive: gets money back. */
export function balances(group) {
  const b = Object.fromEntries(group.members.map((m) => [m.id, 0]));
  for (const e of live(group)) {
    b[e.paidBy] = (b[e.paidBy] ?? 0) + e.base;
    for (const [id, c] of Object.entries(e.shares)) b[id] = (b[id] ?? 0) - c;
  }
  return b;
}

/** Members who paid, owe or received in any entry, deleted ones too (they can be restored). */
export function involved(group) {
  const ids = new Set();
  for (const e of group.expenses) {
    ids.add(e.paidBy);
    if (e.type === 'payment') ids.add(Object.keys(e.shares)[0]);
    else for (const [id, v] of Object.entries(e.split?.values ?? {})) if (v > 0) ids.add(id);
  }
  return ids;
}

/** Shares in the expense's own currency (base shares are rescaled for foreign currencies). */
export function originalShares(e) {
  if (e.rate === 1) return e.shares;
  if (e.type === 'payment') return { [Object.keys(e.shares)[0]]: e.amount };
  return splitShares(e.amount, e.split, e.id);
}

/** What an expense means for one member, in the expense's own currency. */
export function ownEffect(e, memberId) {
  const paid = e.paidBy === memberId ? e.amount : 0;
  const owes = originalShares(e)[memberId] ?? 0;
  return { involved: paid > 0 || owes > 0, net: paid - owes };
}

/** Direct debts between pairs, netted per pair (who owes whom without simplification). */
export function pairwise(group) {
  const owe = new Map(); // "a>b" → cents a owes b
  const add = (a, b, c) => owe.set(`${a}>${b}`, (owe.get(`${a}>${b}`) ?? 0) + c);
  for (const e of live(group)) {
    for (const [id, c] of Object.entries(e.shares)) if (id !== e.paidBy) add(id, e.paidBy, c);
  }
  const ids = group.members.map((m) => m.id).sort();
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const [a, b] = [ids[i], ids[j]];
      const net = (owe.get(`${a}>${b}`) ?? 0) - (owe.get(`${b}>${a}`) ?? 0);
      if (net > 0) out.push({ from: a, to: b, amount: net });
      if (net < 0) out.push({ from: b, to: a, amount: -net });
    }
  }
  return out.sort((x, y) => y.amount - x.amount);
}

/** Transfers to show: simplified (fewest payments, default) or direct per person. */
export function transfers(group) {
  return group.simplify === false ? pairwise(group) : settle(balances(group));
}

/** Fewest transfers that settle all balances (greedy, deterministic). */
export function settle(bal) {
  const sortBy = (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]);
  const creditors = Object.entries(bal).filter(([, v]) => v > 0).sort(sortBy);
  const debtors = Object.entries(bal)
    .filter(([, v]) => v < 0)
    .map(([id, v]) => [id, -v])
    .sort(sortBy);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i][1], creditors[j][1]);
    if (amount > 0) out.push({ from: debtors[i][0], to: creditors[j][0], amount });
    debtors[i][1] -= amount;
    creditors[j][1] -= amount;
    if (debtors[i][1] === 0) i++;
    if (creditors[j][1] === 0) j++;
  }
  return out;
}

/** Spending stats. With memberId: only that member's shares. Payments excluded. */
export function stats(group, memberId = null) {
  const expenses = live(group).filter((e) => e.type === 'expense');
  const value = (e) => (memberId ? (e.shares[memberId] ?? 0) : e.base);
  const byCategory = {};
  const byDay = {};
  const paid = {};
  const consumed = {};
  let total = 0;
  for (const e of expenses) {
    const v = value(e);
    if (!v) continue;
    total += v;
    byCategory[e.category] = (byCategory[e.category] ?? 0) + v;
    byDay[e.date] = (byDay[e.date] ?? 0) + v;
  }
  for (const e of expenses) {
    paid[e.paidBy] = (paid[e.paidBy] ?? 0) + e.base;
    for (const [id, c] of Object.entries(e.shares)) consumed[id] = (consumed[id] ?? 0) + c;
  }
  return { total, byCategory, byDay, paid, consumed };
}
