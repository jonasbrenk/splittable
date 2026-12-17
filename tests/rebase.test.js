import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, applyAll, newGroup, OpError } from '../public/js/core/ops.js';
import { balances } from '../public/js/core/balances.js';
import { rebase, ratesNeeded } from '../public/js/core/rebase.js';

const at = '2026-12-17T10:00:00.000Z';
let n = 0;
const id = (p) => `${p}${String(++n).padStart(8, '0')}`;
const A = 'aaaaaa';
const B = 'bbbbbb';
const C = 'cccccc';

function group(currency = 'PEN', members = [A, B]) {
  return newGroup({ id: 'grp000001', name: 'Trip', emoji: 'x', color: 'ocean', currency, at, members: members.map((m) => ({ id: m, name: m })) });
}
const expense = (g, { amount, currency = g.currency, rate = 1, date, paidBy = A, values = { [A]: 1, [B]: 1 } }) =>
  apply(g, { id: id('op'), at, type: 'expense.save', input: { id: id('ex'), title: 'X', category: 'food', amount, currency, rate, date, paidBy, split: { mode: 'equal', values } } }, A);
const payment = (g, { from = B, to = A, amount, currency = g.currency, rate = 1, date, base }) =>
  apply(g, { id: id('op'), at, type: 'payment.add', input: { id: id('pa'), from, to, amount, currency, rate, date, ...(base ? { base } : {}) } }, from);
const change = (g, to, rates) => apply(g, { id: id('op'), at, type: 'group.currency', from: g.currency, to, rates }, A);

// EUR per PEN: 0.25 on the 1st, 0.20 on the 2nd (a currency losing a fifth of its value).
const toEur = { '2026-12-01': { PEN: 0.25 }, '2026-12-02': { PEN: 0.2 } };

test('every expense at the rate of its own date', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' }); // 100 PEN = 25 €, B owes 12.50 €
  expense(g, { amount: 10000, date: '2026-12-02' }); // 100 PEN = 20 €, B owes 10 €
  change(g, 'EUR', toEur);
  assert.equal(g.currency, 'EUR');
  assert.deepEqual(g.expenses.map((e) => e.base), [2500, 2000]);
  assert.deepEqual(balances(g), { [A]: 2250, [B]: -2250 });
  assert.equal(g.expenses[0].amount, 10000); // own amount and currency stay
  assert.equal(g.expenses[0].currency, 'PEN');
  assert.equal(g.log.at(-1).action, 'currency');
});

test('settled stays settled, even when the rate fell in between', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' }); // B owes 50 PEN = 12.50 € on the 1st
  payment(g, { amount: 5000, date: '2026-12-02' }); // paid on the 2nd: 50 PEN would be 10 € that day
  change(g, 'EUR', toEur);
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0 });
  assert.equal(g.expenses[1].base, 1250);
});

test('a part payment settles the same share as it did', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  payment(g, { amount: 2500, date: '2026-12-02' }); // half of the 50 PEN
  change(g, 'EUR', toEur);
  assert.deepEqual(balances(g), { [A]: 625, [B]: -625 }); // half of 12.50 € still open
});

test('a part payment made in the new currency counts exactly what was paid', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' }); // B owes 12.50 €
  payment(g, { amount: 500, currency: 'EUR', rate: 5, date: '2026-12-02' }); // 5 € (booked as 25 PEN)
  change(g, 'EUR', toEur);
  assert.equal(g.expenses[1].base, 500);
  assert.equal(g.expenses[1].rate, 1);
  assert.deepEqual(balances(g), { [A]: 750, [B]: -750 });
});

test('amounts in the new currency stay exact; values stay fixed afterwards', () => {
  const g = group();
  expense(g, { amount: 3000, currency: 'EUR', rate: 4, date: '2026-12-01' }); // 30 € booked as 120 PEN
  change(g, 'EUR', toEur);
  assert.equal(g.expenses[0].base, 3000);
  assert.equal(g.expenses[0].rate, 1);
  const before = structuredClone(g.expenses);
  expense(g, { amount: 1000, currency: 'EUR', date: '2026-12-02' });
  assert.deepEqual(g.expenses.slice(0, 1), before); // nothing ever recalculated by later entries
});

test('a strongly falling currency: debts keep their value, settlements stay settled', () => {
  // ARS halves: 1000 ARS = 1 € on the 1st, 2000 ARS = 1 € on the 30th. Group was kept in ARS.
  const g = group('ARS', [A, B, C]);
  const rates = { '2026-11-01': { ARS: 0.001 }, '2026-11-30': { ARS: 0.0005 } };
  expense(g, { amount: 1_000_000, date: '2026-11-01', values: { [B]: 1 } }); // A pays 10,000 ARS for B: 10 €
  expense(g, { amount: 1_000_000, date: '2026-11-01', values: { [C]: 1 } }); // and for C: 10 €
  payment(g, { from: B, amount: 1_000_000, date: '2026-11-30' }); // B paid the 10,000 ARS shown: settled
  payment(g, { from: C, amount: 500_000, date: '2026-11-30' }); // C paid half of what was shown
  change(g, 'EUR', rates);
  const b = balances(g);
  assert.equal(b[B], 0); // settled stays settled
  assert.equal(b[C], -500); // half of 10 € still open: 5 €, not 7.50 €
  assert.equal(b[A], 500);
});

test('changing back and forth comes back to the same balances', () => {
  const g = group('PEN', [A, B, C]);
  expense(g, { amount: 13100, date: '2026-12-01', values: { [A]: 1, [B]: 1, [C]: 1 } });
  expense(g, { amount: 6106, date: '2026-12-01', paidBy: B, values: { [A]: 1, [B]: 1, [C]: 1 } });
  expense(g, { amount: 1100, currency: 'EUR', rate: 3.98406, date: '2026-12-02', paidBy: C, values: { [A]: 1, [C]: 1 } });
  payment(g, { from: A, to: B, amount: 1234, date: '2026-12-02' });
  const start = balances(g);
  const pen = { '2026-12-01': { PEN: 0.255 }, '2026-12-02': { PEN: 0.251 } }; // the same tables both ways
  const eur = { '2026-12-01': { EUR: 3.92157 }, '2026-12-02': { EUR: 3.98406 } };
  change(g, 'EUR', pen);
  change(g, 'PEN', eur);
  const end = balances(g);
  for (const m of [A, B, C]) assert.ok(Math.abs(end[m] - start[m]) <= 3, `${m}: ${start[m]} → ${end[m]}`);
});

test('deleted entries are converted too (they can be restored)', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  apply(g, { id: id('op'), at, type: 'expense.delete', expenseId: g.expenses[0].id, deleted: true }, A);
  change(g, 'EUR', toEur);
  assert.equal(g.expenses[0].base, 2500);
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0 });
});

test('the change is refused without every rate, or when the currency changed meanwhile', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  expense(g, { amount: 10000, date: '2026-12-02' });
  assert.deepEqual(ratesNeeded(g, 'EUR'), { '2026-12-01': ['PEN'], '2026-12-02': ['PEN'] });
  assert.throws(() => change(g, 'EUR', { '2026-12-01': { PEN: 0.25 } }), OpError);
  assert.throws(() => apply(g, { id: id('op'), at, type: 'group.currency', from: 'USD', to: 'EUR', rates: toEur }, A), OpError);
  assert.equal(g.currency, 'PEN');
  assert.throws(() => rebase(g, 'EUR', {}));
});

test('an entry made for the old currency (offline) is refused after the change', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  const stale = { id: id('op'), at, type: 'expense.save', ccy: 'PEN', input: { id: id('ex'), title: 'Y', category: 'food', amount: 500, currency: 'PEN', rate: 1, date: '2026-12-02', paidBy: A, split: { mode: 'equal', values: { [A]: 1, [B]: 1 } } } };
  const after = applyAll(g, [{ id: id('op'), at, type: 'group.currency', from: 'PEN', to: 'EUR', rates: toEur }, stale], A);
  assert.equal(after.currency, 'EUR');
  assert.equal(after.expenses.length, 1);
  const ok = applyAll(g, [stale], A); // before the change it goes through
  assert.equal(ok.expenses.length, 2);
});
