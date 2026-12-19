import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, applyAll, newGroup, OpError } from '../public/js/core/ops.js';
import { balances, transfers } from '../public/js/core/balances.js';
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
const payment = (g, { from = B, to = A, amount, currency = g.currency, rate = 1, date, base, full }) =>
  apply(g, { id: id('op'), at, type: 'payment.add', input: { id: id('pa'), from, to, amount, currency, rate, date, ...(base ? { base } : {}), ...(full ? { full } : {}) } }, from);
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

test('paid with "alles ausgeglichen": settled stays settled, even when the rate fell in between', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' }); // B owes 50 PEN = 12.50 € on the 1st
  payment(g, { amount: 5000, date: '2026-12-02', full: true }); // paid on the 2nd: 50 PEN would be 10 € that day
  change(g, 'EUR', toEur);
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0 });
  assert.equal(g.expenses[1].base, 1250);
});

test('an older payment that settled (no mark) stays settled when the rate moved a little', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  payment(g, { amount: 5000, date: '2026-12-02' });
  change(g, 'EUR', { '2026-12-01': { PEN: 0.25 }, '2026-12-02': { PEN: 0.2475 } }); // 1 % apart
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0 });
});

test('a part payment counts at the rate of its day', () => {
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' }); // B owes 12.50 €
  payment(g, { amount: 2500, date: '2026-12-02' }); // 25 PEN on the 2nd: 5 €
  change(g, 'EUR', toEur);
  assert.deepEqual(balances(g), { [A]: 750, [B]: -750 });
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
  payment(g, { from: B, amount: 1_000_000, date: '2026-11-30', full: true }); // B paid what was open: settled
  payment(g, { from: C, amount: 500_000, date: '2026-11-30' }); // C paid 5,000 ARS: 2.50 € that day
  change(g, 'EUR', rates);
  const b = balances(g);
  assert.equal(b[B], 0);
  assert.equal(b[C], -750);
  assert.equal(b[A], 750);
});

// A trip like the real one: PEN, EUR and BOB, part payments, settling, leftovers, someone removed.
function trip() {
  const g = group('PEN', [A, B, C]);
  const all = { [A]: 1, [B]: 1, [C]: 1 };
  expense(g, { amount: 13100, date: '2026-11-22', values: all });
  expense(g, { amount: 6106, date: '2026-11-22', paidBy: B, values: all });
  expense(g, { amount: 1100, currency: 'EUR', rate: 3.9, date: '2026-11-23', paidBy: C, values: all });
  expense(g, { amount: 21000, currency: 'BOB', rate: 0.49, date: '2026-11-24', paidBy: A, values: { [A]: 1, [C]: 1 } });
  payment(g, { from: B, to: A, amount: 1000, date: '2026-11-24' }); // part payment
  const open = transfers(g).find((t) => t.from === C);
  payment(g, { from: C, to: open.to, amount: open.amount - 30, date: '2026-11-25' }); // C settles, but 0.30 PEN stay
  payment(g, { from: C, to: open.to, amount: 30, date: '2026-11-26' }); // (an old conversion leftover), paid later
  apply(g, { id: id('op'), at, type: 'member.update', memberId: C, patch: { archived: true } }, A);
  return g;
}
const tripRates = (to) => {
  const t = { '2026-11-22': 3.95, '2026-11-23': 3.97, '2026-11-24': 3.99, '2026-11-25': 4.02, '2026-11-26': 4.03 }; // PEN per EUR
  const bob = 8.0;
  const r = {};
  for (const [d, pen] of Object.entries(t)) {
    const eur = { EUR: 1, PEN: pen, BOB: bob };
    r[d] = Object.fromEntries(Object.keys(eur).filter((c) => c !== to).map((c) => [c, Number((eur[to] / eur[c]).toPrecision(6))]));
  }
  return r;
};

test('changing back and forth always gives exactly the same, whatever happened before', () => {
  const g = trip();
  const eur1 = structuredClone(g);
  change(eur1, 'EUR', tripRates('EUR'));
  const chain = structuredClone(eur1);
  change(chain, 'PEN', tripRates('PEN'));
  const pen1 = structuredClone(chain);
  change(chain, 'EUR', tripRates('EUR'));
  assert.deepEqual(chain.expenses, eur1.expenses);
  change(chain, 'PEN', tripRates('PEN'));
  assert.deepEqual(chain.expenses, pen1.expenses);
  change(chain, 'BOB', tripRates('BOB'));
  change(chain, 'EUR', tripRates('EUR'));
  assert.deepEqual(chain.expenses, eur1.expenses);
  assert.deepEqual(balances(chain), balances(eur1));
});

test('who settled and was removed stays at 0 in every currency', () => {
  const g = trip();
  assert.equal(balances(g)[C], 0);
  for (const to of ['EUR', 'BOB', 'PEN']) {
    change(g, to, tripRates(to));
    assert.equal(balances(g)[C], 0, to);
    assert.equal(Object.values(balances(g)).reduce((a, b) => a + b, 0), 0);
  }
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

test('whoever was at 0 stays at 0, also without any payment (only expenses that cancel out)', () => {
  const g = group('PEN', [A, B, C]);
  expense(g, { amount: 10000, date: '2026-12-01', paidBy: B, values: { [A]: 1, [B]: 1 } }); // B paid 100 PEN, A owes 50
  expense(g, { amount: 1250, currency: 'EUR', rate: 4, date: '2026-12-02', paidBy: A, values: { [B]: 1 } }); // A paid 12.50 € for B: 50 PEN back
  expense(g, { amount: 3000, date: '2026-12-02', paidBy: C, values: { [A]: 1, [C]: 1 } });
  assert.equal(balances(g)[B], 0);
  change(g, 'EUR', { '2026-12-01': { PEN: 0.25 }, '2026-12-02': { PEN: 0.24 } }); // B's two halves differ in EUR now
  assert.equal(balances(g)[B], 0);
  assert.equal(Object.values(balances(g)).reduce((a, b) => a + b, 0), 0);
});

test('a removed member never shows a debt, however far the rates moved', () => {
  const g = group('PEN', [A, B, C]);
  expense(g, { amount: 30000, date: '2026-12-01', paidBy: A, values: { [A]: 1, [C]: 1 } }); // C owes 150 PEN
  payment(g, { from: C, to: A, amount: 15000, date: '2026-12-20' }); // paid weeks later, after a big move
  apply(g, { id: id('op'), at, type: 'member.update', memberId: C, patch: { archived: true } }, A);
  change(g, 'EUR', { '2026-12-01': { PEN: 0.25 }, '2026-12-20': { PEN: 0.2, EUR: 1 } });
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0, [C]: 0 });
  change(g, 'PEN', { '2026-12-01': { EUR: 4 }, '2026-12-20': { EUR: 5 } });
  assert.deepEqual(balances(g), { [A]: 0, [B]: 0, [C]: 0 });
});

test('a group that never changed: PEN → EUR → PEN gives back exactly the original debts', () => {
  const pen = tripRates('PEN');
  const g = group('PEN', [A, B, C]);
  const all = { [A]: 1, [B]: 1, [C]: 1 };
  expense(g, { amount: 13100, date: '2026-11-22', values: all });
  expense(g, { amount: 1100, currency: 'EUR', rate: pen['2026-11-23'].EUR, date: '2026-11-23', paidBy: C, values: all });
  expense(g, { amount: 21000, currency: 'BOB', rate: pen['2026-11-24'].BOB, date: '2026-11-24', paidBy: B, values: { [A]: 1, [C]: 1 } });
  payment(g, { from: B, to: A, amount: 1000, date: '2026-11-24' }); // part payment in PEN
  payment(g, { from: A, to: C, amount: 500, currency: 'EUR', rate: pen['2026-11-25'].EUR, date: '2026-11-25' }); // part payment in EUR
  const before = balances(g);
  const bases = g.expenses.map((e) => e.base);
  change(g, 'EUR', tripRates('EUR'));
  change(g, 'PEN', pen);
  assert.deepEqual(balances(g), before);
  assert.deepEqual(g.expenses.map((e) => e.base), bases);
});

test('a small payment that cleared a leftover is never erased', () => {
  const g = group('EUR', [A, B]);
  expense(g, { amount: 2000, date: '2026-12-01' }); // B owes 10 €
  payment(g, { amount: 3990, currency: 'PEN', rate: 0.25, date: '2026-12-01', base: 998 }); // 9.98 €
  payment(g, { amount: 2, date: '2026-12-02' }); // the last 2 ct
  change(g, 'PEN', { '2026-12-01': { EUR: 4 }, '2026-12-02': { EUR: 5 } });
  assert.ok(g.expenses.every((e) => e.base > 0));
});

test('nobody owes a removed member, nor the other way round, also person by person', () => {
  const g = group('PEN', [A, B, C]);
  expense(g, { amount: 3000, date: '2026-12-01', paidBy: C, values: { [A]: 1, [B]: 1, [C]: 1 } }); // A, B owe C 10 each
  payment(g, { from: A, to: C, amount: 1000, date: '2026-12-02' });
  payment(g, { from: B, to: C, amount: 1000, date: '2026-12-02' });
  // as on the live group: C at 0 in total, but A owes C 0.20 and C owes B 0.20
  g.expenses[1].base = g.expenses[1].shares[C] = 980;
  g.expenses[2].base = g.expenses[2].shares[C] = 1020;
  apply(g, { id: id('op'), at, type: 'member.update', memberId: C, patch: { archived: true } }, A);
  g.simplify = false;
  change(g, 'EUR', toEur);
  assert.deepEqual(transfers(g), []);
});

test('who owed someone nothing still owes them nothing', () => {
  const g = group('PEN', [A, B, C]);
  g.simplify = false;
  expense(g, { amount: 900, date: '2026-12-01', values: { [A]: 1, [B]: 1, [C]: 1 } }); // B, C owe A 3
  expense(g, { amount: 600, currency: 'EUR', rate: 4, date: '2026-12-01', paidBy: B, values: { [A]: 1, [B]: 1, [C]: 1 } });
  payment(g, { from: C, to: A, amount: 300, date: '2026-12-02' }); // C settles with A
  payment(g, { from: A, to: B, amount: 500, date: '2026-12-02' }); // A pays B 5 (owed 8, minus 3)
  assert.ok(!transfers(g).some((t) => (t.from === C && t.to === A) || (t.from === A && t.to === B)));
  for (const [to, r] of [['EUR', toEur], ['PEN', { '2026-12-01': { EUR: 4 }, '2026-12-02': { EUR: 5 } }]]) {
    change(g, to, r);
    assert.ok(!transfers(g).some((t) => (t.from === C && t.to === A) || (t.from === A && t.to === B)), to);
    assert.ok(transfers(g).some((t) => t.from === C && t.to === B), to);
  }
});

test('an entry made offline before someone changed the currency is booked in the new one, not lost', async () => {
  const { retarget } = await import('../src/rates.js');
  const g = group();
  expense(g, { amount: 10000, date: '2026-12-01' });
  change(g, 'EUR', toEur);
  // made offline while the group was still in PEN
  const ex = { id: id('op'), at, type: 'expense.save', ccy: 'PEN', input: { id: id('ex'), title: 'Y', category: 'food', amount: 2000, currency: 'PEN', rate: 1, date: '2026-12-02', paidBy: B, split: { mode: 'equal', values: { [A]: 1, [B]: 1 } } } };
  const pa = { id: id('op'), at, type: 'payment.add', ccy: 'PEN', input: { id: id('pa'), from: B, to: A, amount: 500, currency: 'EUR', base: 2500, full: true, date: '2026-12-02' } };
  retarget(ex, 'EUR');
  retarget(pa, 'EUR');
  assert.equal(ex.ccy, 'EUR');
  assert.equal(ex.input.rate, undefined);
  assert.equal(pa.input.base, undefined);
  ex.input.rate = 0.2; // what fillRates puts in
  apply(g, ex, B, true);
  apply(g, pa, B, true);
  assert.equal(g.expenses.at(-2).base, 400);
  assert.equal(g.expenses.at(-1).base, 500);
  assert.equal(g.expenses.at(-1).full, true);
});

test('an entry made on its own day counts by the table it was booked with, also after changing back and forth', () => {
  // Booked on the 3rd with the newest table then (the 2nd's); the 3rd's own table, published later, differs.
  const later = { '2026-12-02': { PEN: 0.2 }, '2026-12-03': { PEN: 0.1 } };
  const g = group('EUR');
  apply(g, { id: id('op'), at, type: 'expense.save', input: { id: id('ex'), title: 'X', category: 'food', amount: 10000, currency: 'PEN', rate: 0.2, rateDate: '2026-12-02', date: '2026-12-03', paidBy: A, split: { mode: 'equal', values: { [A]: 1, [B]: 1 } } } }, A, true);
  const before = balances(g);
  assert.deepEqual(before, { [A]: 1000, [B]: -1000 });
  assert.deepEqual(ratesNeeded(g, 'USD'), { '2026-12-02': ['PEN'] });
  change(g, 'PEN', { '2026-12-02': {} });
  change(g, 'EUR', later);
  assert.deepEqual(balances(g), before);
  assert.equal(g.expenses[0].rateDate, '2026-12-02');
});

test('the server notes which table an entry of today was booked with', async () => {
  const { fillRates } = await import('../src/rates.js');
  const saved = { caches: globalThis.caches, fetch: globalThis.fetch };
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async () => new Response(JSON.stringify({ date: '2026-12-02', eur: { pen: 5, eur: 1, usd: 1.1 } }));
  try {
    const today = new Date().toISOString().slice(0, 10);
    const op = { type: 'expense.save', ccy: 'EUR', input: { currency: 'PEN', date: today, rateDate: '2020-01-01' } };
    assert.equal(await fillRates('https://app.test', { waitUntil() {} }, op), true);
    assert.equal(op.input.rate, 0.2);
    assert.equal(op.input.rateDate, '2026-12-02');
    const own = { type: 'expense.save', ccy: 'PEN', input: { currency: 'PEN', date: today, rateDate: '2020-01-01' } };
    await fillRates('https://app.test', { waitUntil() {} }, own);
    assert.equal(own.input.rateDate, undefined); // in the group currency: no table at all
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('the server keeps the rate the app booked with when that table gives it, else puts in its own', async () => {
  const { fillRates } = await import('../src/rates.js');
  const saved = { caches: globalThis.caches, fetch: globalThis.fetch };
  const asked = [];
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const d = String(url).match(/@(\d{4}-\d{2}-\d{2})\//)?.[1] ?? '2026-12-14';
    return new Response(JSON.stringify({ date: d, eur: { pen: d === '2026-12-14' ? 4 : 5, eur: 1 } }));
  };
  const ctx = { waitUntil() {} };
  try {
    // Booked offline on the 15th with the 14th's table: kept.
    const own = { type: 'expense.save', ccy: 'EUR', input: { currency: 'PEN', date: '2026-12-15', rate: 0.25, rateDate: '2026-12-14' } };
    await fillRates('https://app.test', ctx, own);
    assert.equal(own.input.rate, 0.25);
    assert.equal(own.input.rateDate, '2026-12-14');
    // A rate no table gives (typed in, made up): replaced by the one of its day.
    const fake = { type: 'expense.save', ccy: 'EUR', input: { currency: 'PEN', date: '2026-12-15', rate: 0.5, rateDate: '2026-12-14' } };
    await fillRates('https://app.test', ctx, fake);
    assert.equal(fake.input.rate, 0.2);
    assert.equal(fake.input.rateDate, undefined);
    // A table more than a week older than the entry does not count.
    const old = { type: 'expense.save', ccy: 'EUR', input: { currency: 'PEN', date: '2026-12-25', rate: 0.25, rateDate: '2026-12-14' } };
    await fillRates('https://app.test', ctx, old);
    assert.equal(old.input.rate, 0.2);
    // Today: today's own table is asked for first, not only `latest`.
    asked.length = 0;
    const today = new Date().toISOString().slice(0, 10);
    await fillRates('https://app.test', ctx, { type: 'expense.save', ccy: 'EUR', input: { currency: 'PEN', date: today } });
    assert.match(asked[0], new RegExp(`@${today}/`));
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('a change made before the day\'s own table was out keeps counting by the table it used: no drift later', () => {
  const g = group('EUR');
  expense(g, { amount: 10000, currency: 'PEN', rate: 0.25, date: '2026-12-03' }); // booked with the 3rd's table
  expense(g, { amount: 3000, date: '2026-12-04', paidBy: B }); // in EUR: no table needed then
  const before = balances(g);
  // On the 4th, before the 4th's table is out: the EUR entry goes into PEN by the 3rd's table (the server says so).
  apply(g, { id: id('op'), at, type: 'group.currency', from: 'EUR', to: 'PEN', rates: { '2026-12-04': { EUR: 4 } }, tables: { '2026-12-04': '2026-12-03' } }, A);
  assert.equal(g.expenses[1].rateDate, '2026-12-03');
  assert.equal(g.expenses[0].rateDate, undefined); // its own table: nothing to note
  const inPen = balances(g);
  // Back to EUR, then into PEN again once the 4th's own table (another rate) is out: the same as the first time.
  change(g, 'EUR', { '2026-12-03': { PEN: 0.25 } });
  assert.deepEqual(balances(g), before);
  assert.deepEqual(ratesNeeded(g, 'PEN'), { '2026-12-03': ['EUR'] });
  change(g, 'PEN', { '2026-12-03': { EUR: 4 }, '2026-12-04': { EUR: 5 } });
  assert.deepEqual(balances(g), inPen);
});

test('editing an entry keeps the table it counts by only while its day stays, and is never left pending', () => {
  const g = group('EUR');
  const save = (input) => apply(g, { id: id('op'), at, type: 'expense.save', input: { title: 'X', category: 'food', paidBy: A, split: { mode: 'equal', values: { [A]: 1, [B]: 1 } }, ...input } }, A);
  save({ id: 'exedit0001', amount: 10000, currency: 'PEN', rate: 0.25, rateDate: '2026-12-02', date: '2026-12-03' });
  assert.equal(g.expenses[0].rateDate, '2026-12-02');
  save({ id: 'exedit0001', amount: 10000, currency: 'PEN', rate: 0.2, date: '2026-12-05' }); // other day: its own table
  assert.equal(g.expenses[0].rateDate, undefined);
  save({ id: 'exedit0001', amount: 10000, currency: 'PEN', rate: null, date: '2026-12-05' }); // offline, no table
  assert.equal(g.expenses[0].pending, true);
  save({ id: 'exedit0001', amount: 10000, currency: 'PEN', rate: 0.2, date: '2026-12-05' });
  assert.equal(g.expenses[0].pending, undefined);
  // In the group currency after a change: the table it was converted by stays while the day does.
  g.expenses[0] = { ...g.expenses[0], currency: 'EUR', amount: 2000, rate: 1, base: 2000, rateDate: '2026-12-04' };
  save({ id: 'exedit0001', title: 'Y', amount: 2000, currency: 'EUR', rate: 1, date: '2026-12-05' });
  assert.equal(g.expenses[0].rateDate, '2026-12-04');
  save({ id: 'exedit0001', amount: 2000, currency: 'EUR', rate: 1, date: '2026-12-06' });
  assert.equal(g.expenses[0].rateDate, undefined);
});
