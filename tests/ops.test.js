import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, applyAll, newGroup, OpError } from '../public/js/core/ops.js';
import { balances, transfers, involved } from '../public/js/core/balances.js';
import { convertShown } from '../public/js/core/money.js';

const at = '2026-11-29T10:00:00.000Z';
const base = () =>
  newGroup({ id: 'grp000001', name: ' Trip ', emoji: '🦙', color: 'ocean', currency: 'PEN', at, members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }] });
const exp = (id, extra = {}) => ({
  id: `op${id}xxxx`, at, type: 'expense.save',
  input: { id: `ex${id}xxxx`, title: 'Taxi', category: 'transport', amount: 1000, currency: 'PEN', rate: 1, date: '2026-11-28', paidBy: 'aaaaaa', split: { mode: 'equal', values: { aaaaaa: 1, bbbbbb: 1 } }, ...extra },
});

test('expense ops build the same expense as before and log it', () => {
  const g = base();
  assert.equal(g.name, 'Trip');
  apply(g, exp(1), 'aaaaaa');
  assert.deepEqual(balances(g), { aaaaaa: 500, bbbbbb: -500 });
  assert.equal(g.log[0].action, 'add');
  apply(g, exp(2, { id: 'ex1xxxx', amount: 2000 }), 'bbbbbb');
  assert.equal(g.expenses.length, 1);
  assert.equal(g.log[1].action, 'edit');
  assert.equal(g.expenses[0].createdBy, 'aaaaaa');
});

test('invalid ops are rejected without changing the group', () => {
  const g = base();
  assert.throws(() => apply(g, exp(3, { paidBy: 'zzzzzz' }), 'aaaaaa'), OpError);
  assert.throws(() => apply(g, exp(4, { amount: -5 }), 'aaaaaa'), OpError);
  assert.throws(() => apply(g, exp(5, { split: { mode: 'exact', values: { aaaaaa: 1 } } }), 'aaaaaa'), OpError);
  assert.throws(() => apply(g, { id: 'op6xxxx', at, type: 'group.update', patch: { photo: 'javascript:x' } }, 'aaaaaa'), OpError);
  assert.equal(g.expenses.length, 0);
  const after = applyAll(g, [exp(7, { paidBy: 'nope00' }), exp(8)], 'aaaaaa');
  assert.equal(after.expenses.length, 1);
  assert.equal(g.expenses.length, 0);
});

test('currency is locked once there are expenses', () => {
  const g = base();
  apply(g, { id: 'op9xxxx', at, type: 'group.update', patch: { currency: 'EUR' } }, 'aaaaaa');
  assert.equal(g.currency, 'EUR');
  apply(g, exp(10, { currency: 'EUR' }), 'aaaaaa');
  assert.throws(() => apply(g, { id: 'op11xxxx', at, type: 'group.update', patch: { currency: 'USD' } }, 'aaaaaa'), OpError);
});

test('group currency is fixed once there are entries: nothing is ever converted', () => {
  const g = base();
  apply(g, exp(20), 'aaaaaa');
  const before = structuredClone(g.expenses);
  // Also the old conversion op (currency plus a rate per entry) is refused.
  assert.throws(() => apply(g, { id: 'op21xxxx', at, type: 'group.update', patch: { currency: 'EUR', rates: { ex20xxxx: 0.25 } } }, 'aaaaaa'), OpError);
  assert.equal(g.currency, 'PEN');
  assert.deepEqual(g.expenses, before);
});

test('payments can default to another currency; the group currency is the default', () => {
  const g = base();
  apply(g, { id: 'op22xxxx', at, type: 'group.update', patch: { payCurrency: 'USD' } }, 'aaaaaa');
  assert.equal(g.payCurrency, 'USD');
  apply(g, { id: 'op23xxxx', at, type: 'group.update', patch: { payCurrency: 'PEN' } }, 'aaaaaa');
  assert.equal(g.payCurrency, null); // the group currency is stored as the default
  assert.throws(() => apply(g, { id: 'op24xxxx', at, type: 'group.update', patch: { payCurrency: 'XYZ1' } }, 'aaaaaa'), OpError);
});

test('settled in EUR stays settled when the open amounts are offered in PEN', () => {
  const g = newGroup({ id: 'grpeur001', name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', at, members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }, { id: 'cccccc', name: 'C' }] });
  const eq = { mode: 'equal', values: { aaaaaa: 1, bbbbbb: 1, cccccc: 1 } };
  apply(g, { id: 'op30xxxx', at, type: 'expense.save', input: { id: 'ex30xxxx', title: 'Essen', category: 'food', amount: 2500, currency: 'EUR', rate: 1, date: '2026-11-01', paidBy: 'aaaaaa', split: eq } }, 'aaaaaa');
  apply(g, { id: 'op31xxxx', at, type: 'expense.save', input: { id: 'ex31xxxx', title: 'Bus', category: 'transport', amount: 18000, currency: 'PEN', rate: 0.2556, date: '2026-11-03', paidBy: 'bbbbbb', split: eq } }, 'aaaaaa');
  for (const t of transfers(g)) apply(g, { id: `op${t.from}${t.to}`.slice(0, 32), at, type: 'payment.add', input: { id: `pa${t.from}${t.to}`.slice(0, 32), ...t, date: '2026-11-09' } }, 'aaaaaa');
  const shownPen = Object.values(balances(g)).map((c) => convertShown(c, 3.9123));
  assert.deepEqual(shownPen, [0, 0, 0]);
});

test('paying the open amount in another currency settles it to the cent', () => {
  const g = newGroup({ id: 'grpeur002', name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', at, members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }] });
  apply(g, { id: 'op40xxxx', at, type: 'expense.save', input: { id: 'ex40xxxx', title: 'Hostel', category: 'stay', amount: 2501, currency: 'EUR', rate: 1, date: '2026-11-01', paidBy: 'aaaaaa', split: { mode: 'equal', values: { aaaaaa: 1, bbbbbb: 1 } } } }, 'aaaaaa');
  const [t] = transfers(g);
  const pen = convertShown(t.amount, 3.9123); // what the app shows and suggests
  // Booked with the exact open amount, although pen × rate is a little off.
  apply(g, { id: 'op41xxxx', at, type: 'payment.add', input: { id: 'pa41xxxx', from: t.from, to: t.to, amount: pen, currency: 'PEN', rate: 0.25561, base: t.amount, date: '2026-11-10' } }, 'aaaaaa');
  assert.deepEqual(Object.values(balances(g)), [0, 0]);
  const p = g.expenses.at(-1);
  assert.deepEqual([p.amount, p.currency, p.base], [pen, 'PEN', t.amount]);
  // A base that does not fit the amount at all is refused.
  assert.throws(() => apply(g, { id: 'op42xxxx', at, type: 'payment.add', input: { id: 'pa42xxxx', from: 'bbbbbb', to: 'aaaaaa', amount: 100, currency: 'PEN', rate: 0.25, base: 5000, date: '2026-11-10' } }, 'aaaaaa'), OpError);
});

test('shown amounts: 0 stays 0, anything else never becomes 0', () => {
  assert.equal(convertShown(0, 3.9), 0);
  assert.equal(convertShown(1, 0.2), 1);
  assert.equal(convertShown(-1, 0.2), -1);
  assert.equal(convertShown(-1250, 3.9123), -4890);
});

test('payment in another currency counts at its rate', () => {
  const g = newGroup({ id: 'grouppayfx01', name: 'T', emoji: 'x', color: 'ocean', currency: 'PEN', members: [{ id: 'memberaaaaaa', name: 'A' }, { id: 'memberbbbbbb', name: 'B' }], at: 't' });
  apply(g, { id: 'oppayfx00001', at: 't', type: 'payment.add', input: { id: 'payfx0000001', from: 'memberaaaaaa', to: 'memberbbbbbb', amount: 1000, date: '2026-11-30', currency: 'EUR', rate: 4 } }, 'memberaaaaaa');
  const p = g.expenses[0];
  assert.equal(p.currency, 'EUR');
  assert.equal(p.amount, 1000);
  assert.equal(balances(g).memberaaaaaa, 4000);
  const noRate = { id: 'oppayfx00002', at: 't', type: 'payment.add', input: { id: 'payfx0000002', from: 'memberaaaaaa', to: 'memberbbbbbb', amount: 1000, date: '2026-11-30', currency: 'EUR' } };
  assert.throws(() => apply(structuredClone(g), noRate, 'memberaaaaaa', true)); // the server needs the rate
});

test('in the app an entry without rate is noted (pending, counts 0) until the server has booked it', () => {
  const g = newGroup({ id: 'grouppend001', name: 'T', emoji: 'x', color: 'ocean', currency: 'PEN', members: [{ id: 'memberaaaaaa', name: 'A' }, { id: 'memberbbbbbb', name: 'B' }], at: 't' });
  const exp = { id: 'oppend000001', at: 't', type: 'expense.save', input: { id: 'expend000001', title: 'Essen', category: 'food', amount: 20000, currency: 'BOB', rate: null, date: '2026-12-12', paidBy: 'memberaaaaaa', split: { mode: 'equal', values: { memberaaaaaa: 1, memberbbbbbb: 1 } } } };
  const pay = { id: 'oppend000002', at: 't', type: 'payment.add', input: { id: 'papend000001', from: 'memberbbbbbb', to: 'memberaaaaaa', amount: 500, date: '2026-12-12', currency: 'EUR' } };
  const local = applyAll(g, [exp, pay], 'memberaaaaaa');
  assert.deepEqual(local.expenses.map((e) => [e.pending, e.base]), [[true, 0], [true, 0]]);
  assert.deepEqual(balances(local), { memberaaaaaa: 0, memberbbbbbb: 0 });
  assert.throws(() => apply(structuredClone(g), exp, 'memberaaaaaa', true), OpError);
  // On the server, with the rate of the day put in (index.js): booked.
  const server = structuredClone(g);
  apply(server, { ...exp, input: { ...exp.input, rate: 0.5 } }, 'memberaaaaaa', true);
  assert.equal(server.expenses[0].base, 10000);
  assert.equal(server.expenses[0].pending, undefined);
  // Settling exactly needs no rate at all: booked as the open amount.
  apply(server, { id: 'oppend000003', at: 't', type: 'payment.add', input: { id: 'papend000002', from: 'memberbbbbbb', to: 'memberaaaaaa', amount: 1234, base: 5000, date: '2026-12-12', currency: 'EUR' } }, 'memberbbbbbb', true);
  assert.deepEqual(balances(server), { memberaaaaaa: 0, memberbbbbbb: 0 });
});

test('existing groups keep working unchanged (stored before this model, incl. an old currency conversion)', () => {
  // As the previous version stored it: switched from EUR to PEN, every entry re-based at its own day's rate, so a
  // group that was settled in EUR owes a few céntimos now. No displayCurrency / payCurrency fields.
  const legacy = {
    ...newGroup({ id: 'grplegacy1', name: 'Alt', emoji: 'x', color: 'ocean', currency: 'PEN', at, members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }] }),
    version: 7,
    expenses: [
      { id: 'exold001', type: 'expense', title: 'Essen', category: 'food', amount: 2000, currency: 'EUR', rate: 3.91, base: 7820, date: '2026-11-01', paidBy: 'aaaaaa', split: { mode: 'equal', values: { aaaaaa: 1, bbbbbb: 1 } }, shares: { aaaaaa: 3910, bbbbbb: 3910 }, note: '', photo: null, deleted: false },
      { id: 'paold001', type: 'payment', title: '', category: null, amount: 1000, currency: 'EUR', rate: 3.88, base: 3880, date: '2026-11-09', paidBy: 'bbbbbb', split: null, shares: { aaaaaa: 3880 }, deleted: false },
    ],
  };
  const g = structuredClone(legacy);
  assert.deepEqual(balances(g), { aaaaaa: 30, bbbbbb: -30 }); // the old leftover, exactly as before
  // Old app versions still send the old conversion: refused, nothing changes.
  assert.throws(() => apply(g, { id: 'op50xxxx', at, type: 'group.update', patch: { currency: 'EUR', rates: { exold001: 0.2557, paold001: 0.2577 } } }, 'aaaaaa'), OpError);
  assert.deepEqual(g, legacy);
  // New settings work on it, and the leftover can be settled exactly, also in EUR.
  apply(g, { id: 'op51xxxx', at, type: 'group.update', patch: { payCurrency: 'EUR' } }, 'aaaaaa');
  const [t] = transfers(g);
  // rate: PEN per EUR (group currency per unit of the paid currency); shown amount: 30 céntimos → 0,08 €.
  apply(g, { id: 'op52xxxx', at, type: 'payment.add', input: { id: 'pa52xxxx', from: t.from, to: t.to, amount: convertShown(t.amount, 0.2557), currency: 'EUR', rate: 3.911, base: t.amount, date: '2026-12-06' } }, 'aaaaaa');
  assert.deepEqual(balances(g), { aaaaaa: 0, bbbbbb: 0 });
});

test('the smallest leftover (one cent) can be settled exactly in another currency', () => {
  const g = newGroup({ id: 'grptiny01', name: 'T', emoji: 'x', color: 'ocean', currency: 'PEN', at, members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }] });
  apply(g, { id: 'op60xxxx', at, type: 'expense.save', input: { id: 'ex60xxxx', title: 'Wasser', category: 'food', amount: 1, currency: 'PEN', rate: 1, date: '2026-11-01', paidBy: 'aaaaaa', split: { mode: 'exact', values: { bbbbbb: 1 } } } }, 'aaaaaa');
  const [t] = transfers(g);
  assert.equal(t.amount, 1);
  const eur = convertShown(t.amount, 0.2557); // 0,01 €, never 0
  apply(g, { id: 'op61xxxx', at, type: 'payment.add', input: { id: 'pa61xxxx', from: t.from, to: t.to, amount: eur, currency: 'EUR', rate: 3.911, base: 1, date: '2026-12-06' } }, 'aaaaaa');
  assert.deepEqual(balances(g), { aaaaaa: 0, bbbbbb: 0 });
});

test('a member with an account keeps its name', () => {
  const g = newGroup({ id: 'grp000009', name: 'T', emoji: 'x', color: 'ocean', currency: 'EUR', at: '2026-12-18T10:00:00.000Z', members: [{ id: 'aaaaaa', name: 'A' }, { id: 'bbbbbb', name: 'B' }] });
  g.members[1].claimed = true;
  assert.throws(() => apply(g, { id: 'op00000001', at: '2026-12-18T10:00:00.000Z', type: 'member.update', memberId: 'bbbbbb', patch: { name: 'X' } }, 'aaaaaa'), OpError);
  apply(g, { id: 'op00000002', at: '2026-12-18T10:00:00.000Z', type: 'member.update', memberId: 'aaaaaa', patch: { name: 'Anna' } }, 'bbbbbb');
  assert.equal(g.members[0].name, 'Anna');
});

test('involved: who paid, owes or received in any entry, deleted ones too', () => {
  const g = {
    expenses: [
      { type: 'expense', paidBy: 'a', split: { mode: 'exact', values: { a: 500, b: 500, c: 0 } }, shares: { a: 500, b: 500, c: 0 } },
      { type: 'payment', paidBy: 'b', shares: { d: 300 } },
      { type: 'expense', paidBy: 'a', split: { mode: 'equal', values: { e: 1 } }, shares: { e: 100 }, deleted: true },
    ],
  };
  assert.deepEqual([...involved(g)].sort(), ['a', 'b', 'd', 'e']);
});
