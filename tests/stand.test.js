import test from 'node:test';
import assert from 'node:assert/strict';
import { standText } from '../public/js/core/stand.js';

test('standText: today, yesterday and before, by calendar day', () => {
  const now = new Date(2026, 0, 2, 0, 10);
  assert.equal(standText(new Date(2026, 0, 2, 0, 5), now), 'heute, 00:05');
  assert.equal(standText(new Date(2026, 0, 1, 23, 59), now), 'gestern, 23:59');
  assert.equal(standText(new Date(2025, 11, 27, 18, 5), now), '27. Dez. 2025, 18:05');
  assert.equal(standText(new Date(2026, 2, 28, 12, 0), new Date(2026, 2, 30, 1, 0)), '28. März, 12:00'); // over a clock change
});
