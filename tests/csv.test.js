import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readSplitwise, toEntries, groupCsv } from '../public/js/core/csv.js';
import { newGroup, apply } from '../public/js/core/ops.js';
import { balances } from '../public/js/core/balances.js';

const SAMPLE = `Datum,Beschreibung,Kategorie,Kosten,Währung,Anna,Ben,Cem

2026-01-02,Hotel,Hotel,90.00,EUR,60.00,-30.00,-30.00
2026-01-02,"Pizza, groß",Restaurant,30.00,EUR,-10.00,20.00,-10.00
2026-01-03,Eigener Kaffee,Allgemein,4.00,EUR,0.00,0.00,0.00
2026-01-03,'+ Taxi,Taxi,12.00,EUR,-6.00,0.00,6.00
2026-01-04,Ben zahlte Anna,Zahlung,20.00,EUR,-20.00,20.00,0.00

2026-01-04,Gesamtbilanz, , ,EUR,24.00,10.00,-34.00
`;

function importInto(text) {
  const { members, currency, rows } = readSplitwise(text);
  const ids = Object.fromEntries(members.map((n, i) => [n, `member${i}aaaa`]));
  const g = newGroup({ id: 'groupaaaaaaa', name: 'T', emoji: 'x', color: 'ocean', currency, members: members.map((n) => ({ id: ids[n], name: n })), at: 't' });
  const { entries, skipped } = toEntries(rows, ids);
  const list = entries.map((e, k) => {
    const id = `entry${String(k).padStart(7, '0')}`;
    return e.kind === 'expense'
      ? { kind: 'expense', input: { ...e.input, id } }
      : { kind: 'payment', input: { id, from: e.from, to: e.to, amount: e.amount, date: e.date } };
  });
  apply(g, { id: 'importopaaaa', at: 't', type: 'import', source: 'Splitwise', entries: list }, ids[members[0]]);
  return { g, ids, members, entries, skipped };
}

test('parseCsv handles quotes and CRLF', () => {
  assert.deepEqual(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\n'), [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
});

test('Splitwise import reproduces the balances', () => {
  const { g, ids, entries, skipped } = importInto(SAMPLE);
  assert.equal(skipped, 1); // own coffee: no effect on anyone
  assert.equal(entries.filter((e) => e.kind === 'payment').length, 1);
  const b = balances(g);
  assert.deepEqual([b[ids.Anna], b[ids.Ben], b[ids.Cem]], [2400, 1000, -3400]);
  const taxi = g.expenses.find((e) => e.title === '+ Taxi');
  assert.equal(taxi.category, 'transport');
  assert.equal(taxi.paidBy, ids.Cem);
  assert.equal(taxi.imported, 'Splitwise');
  assert.ok(g.log.every((l) => l.action === 'import' && l.source === 'Splitwise'));
});

test('an import with one bad entry changes nothing', () => {
  const { g, ids } = importInto(SAMPLE);
  const before = structuredClone(g);
  const bad = { kind: 'payment', input: { id: 'paymentbbbbb', from: ids.Anna, to: ids.Anna, amount: 100, date: '2026-01-05' } };
  const good = { kind: 'payment', input: { id: 'paymentccccc', from: ids.Anna, to: ids.Ben, amount: 100, date: '2026-01-05' } };
  assert.throws(() => apply(structuredClone(g), { id: 'importopbbbb', at: 't', type: 'import', source: 'x', entries: [good, bad] }, ids.Anna));
  assert.deepEqual(g, before);
});

test('export can be imported again with the same balances', () => {
  const { g, ids } = importInto(SAMPLE);
  const again = importInto(groupCsv(g));
  const b1 = balances(g);
  const b2 = balances(again.g);
  for (const n of ['Anna', 'Ben', 'Cem']) assert.equal(b2[again.ids[n]], b1[ids[n]]);
});

test('a "Bezahlt von" column is not a person and names the payer', () => {
  const csv = 'Datum,Beschreibung,Kategorie,Kosten,Währung,Anna,Ben,Bezahlt von\n2026-01-02,Taxi,Taxi,10.00,EUR,5.00,-5.00,Anna\n';
  const { members, rows } = readSplitwise(csv);
  assert.deepEqual(members, ['Anna', 'Ben']);
  assert.equal(rows[0].paidBy, 'Anna');
});

test('export names the payer', () => {
  const { g } = importInto(SAMPLE);
  const csv = groupCsv(g);
  assert.match(csv.split('\n')[0], /,Bezahlt von,Original,Kurs$/);
  assert.match(csv, /Hotel,Unterkunft,90\.00,EUR,60\.00,-30\.00,-30\.00,Anna,,\n/);
});

test('readSplitwise rejects other files', () => {
  assert.throws(() => readSplitwise('foo,bar\n1,2\n'));
});
