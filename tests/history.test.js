import test from 'node:test';
import assert from 'node:assert/strict';
import { foreignCurrencies, plan, series, unitsFor } from '../public/js/core/history.js';

const e = (date, currency, more = {}) => ({ id: `${date}${currency}`, type: 'expense', date, currency, ...more });
const group = (expenses, more = {}) => ({ currency: 'EUR', expenses, ...more });

test('history: the foreign currencies, in the order they came up', () => {
  const g = group([e('2026-12-05', 'USD'), e('2026-12-01', 'PEN'), e('2026-12-02', 'EUR'), e('2026-12-06', 'PEN')], { payCurrency: 'BOB' });
  assert.deepEqual(foreignCurrencies(g), ['PEN', 'USD', 'BOB']);
  assert.deepEqual(foreignCurrencies(group([e('2026-12-02', 'EUR')])), []);
});

test('history: at least 30 days, start and today always in, a long time in at most about 60 steps', () => {
  const at = (date) => plan(group(date ? [e(date, 'PEN')] : []), '2026-12-26');
  const young = at('2026-12-20');
  assert.deepEqual([young.start, young.dates[0], young.dates.at(-1), young.dates.length], ['2026-12-20', '2026-11-26', '2026-12-26', 31]);
  assert.ok(young.dates.includes('2026-12-20'));
  assert.equal(at(null).start, null);
  assert.equal(at('2027-02-01').start, '2026-12-26'); // an entry in the future
  for (const d of ['2026-11-25', '2026-10-01', '2025-07-13', '2024-03-02', '2019-01-01']) {
    const { start, dates } = at(d);
    assert.equal(start, d < '2024-03-02' ? '2024-03-02' : d);
    assert.deepEqual([dates[0], dates.at(-1)], [start, '2026-12-26']);
    assert.ok(dates.length <= 62 && new Set(dates).size === dates.length, `${d}: ${dates.length}`);
  }
});

test('history: change since the start; up means the foreign currency costs more', () => {
  const tables = { '2026-12-01': { EUR: 1, PEN: 5 }, '2026-12-03': { EUR: 1, PEN: 4 }, '2026-12-05': { EUR: 1, PEN: 2, XXX: null } };
  const [pen, none] = series(tables, ['PEN', 'XXX'], 'EUR', '2026-12-04'); // that day's own is missing: the one before
  assert.deepEqual(pen.points.map((p) => [p.rate, Math.round(p.pct)]), [[0.2, -20], [0.25, 0], [0.5, 100]]);
  assert.deepEqual(none.points, []);
  assert.equal(series(tables, ['PEN'], 'EUR', null)[0].points[0].pct, 0);
  assert.deepEqual([0.25, 0.0061, 0.00005, 3].map(unitsFor), [100, 1000, 100000, 100]);
});
