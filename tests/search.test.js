import test from 'node:test';
import assert from 'node:assert/strict';
import { matcher } from '../public/js/core/search.js';
import { recentGroups } from '../public/js/core/split.js';

const names = { a: 'Du Anna', b: 'Ben', c: 'Cem' };
const entries = [
  { id: 'hostel', type: 'expense', title: 'Hostel Lima', category: 'stay', note: '', paidBy: 'b', amount: 123450, base: 30862, shares: { a: 1 } },
  { id: 'cafe', type: 'expense', title: 'Café', category: 'food', note: 'mit Kuchen', paidBy: 'a', amount: 2590, base: 2590, shares: { a: 1 } },
  { id: 'bus', type: 'expense', title: 'Bus 25', category: 'transport', paidBy: 'c', amount: 25000, base: 25000, shares: { a: 1 } },
  { id: 'pay', type: 'payment', paidBy: 'c', amount: 1000, base: 1000, shares: { b: 1000 } },
];
const find = (q) => entries.filter(matcher(q, (id) => names[id])).map((e) => e.id).join();

test('search: title, note, category, person, several words', () => {
  assert.equal(find(''), 'hostel,cafe,bus,pay');
  assert.deepEqual(['HOST', 'cafe', 'kuchen', 'unterkunft', 'zahlung', 'xyz'].map(find), ['hostel', 'cafe', 'cafe', 'hostel', 'pay', '']);
  assert.deepEqual(['ben', 'du', 'anna', 'ben lima', 'ben kuchen'].map(find), ['hostel,pay', 'cafe', 'cafe', 'hostel', '']);
});

test('search: amounts, as shown or in the group currency', () => {
  assert.deepEqual(['1.234,50', '1234', '1234,5', '308', '308,62'].map(find), ['hostel', 'hostel', 'hostel', 'hostel', 'hostel']);
  assert.deepEqual(['25', '25,9', '25.90 €', '250', '2'].map(find), ['cafe,bus', 'cafe', 'cafe', 'bus', 'bus']);
  assert.equal(find('10 cem'), 'pay');
});

test('split: whom I lately split with, without everyone, the deleted and the others\' entries', () => {
  const e = (n, ids, more = {}) => ({ type: 'expense', createdBy: 'a', createdAt: `2026-12-0${n}`, split: { mode: 'equal', values: Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, ids.includes(id) ? 1 : 0])) }, ...more });
  const list = [e(1, 'ab'), e(2, 'bc'), e(3, 'ab'), e(4, 'abcd'), e(5, 'ac', { deleted: true }), e(6, 'ad', { createdBy: 'b' }), e(7, 'cd', { split: { mode: 'exact', values: { c: 5, d: 5 } } })];
  assert.deepEqual(recentGroups(list, 'a', ['a', 'b', 'c', 'd']), [['a', 'b'], ['b', 'c']]);
  assert.deepEqual(recentGroups(list, 'a', ['a', 'b', 'd']), [['a', 'b']]); // c is gone
  assert.deepEqual(recentGroups(list, 'a', ['a', 'b']), []);
});
