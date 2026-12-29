import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNumber, parseNumber, unitsOf } from '../public/js/core/convert.js';
import { ticks } from '../public/js/core/history.js';

test('convert: typed numbers, German and English', () => {
  const cases = { 100: 100, '12,5': 12.5, '12.50': 12.5, '1.234': 1234, '1.234,56': 1234.56, '1,234.56': 1234.56, '1.234.567': 1234567, '0,02': 0.02, '0.025': 0.025, '5,': 5, ',5': 0.5, '1 000': 1000 };
  for (const [text, v] of Object.entries(cases)) assert.equal(parseNumber(text), v, text);
  for (const bad of ['', ',', 'abc', '-5', '1,2,3', '1e5']) assert.equal(parseNumber(bad), null, bad);
});

test('convert: what is shown can be typed again', () => {
  assert.deepEqual([[1234.5, 'EUR'], [0.268, 'EUR'], [0.0000361, 'EUR'], [0.5, 'EUR'], [0, 'EUR'], [16345.2, 'JPY']].map((x) => formatNumber(...x)), ['1.234,50', '0,268', '0,0000361', '0,50', '0,00', '16.345']);
  for (const v of [1234.5, 0.268, 0.0000361, 1234567.89]) assert.equal(parseNumber(formatNumber(v, 'EUR')), v);
});

test('convert: units for a readable rate; axis steps', () => {
  assert.deepEqual([3.73, 0.268, 0.0061, 0.000036].map(unitsOf), [1, 1, 100, 10000]);
  assert.deepEqual(ticks(3.52, 3.98).list.map((v) => v.toFixed(ticks(3.52, 3.98).digits)), ['3.6', '3.8']);
});
