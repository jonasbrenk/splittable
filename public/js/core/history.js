// How the currencies of a group moved against its own over time (views/history.js). Pure: dates in, points out.
import { live } from './balances.js';

export const FIRST_DAY = '2024-03-02'; // no rate tables before
const DAY = 86_400_000;
const MIN_DAYS = 30;
const MAX_POINTS = 60;
const ms = (iso) => Date.parse(`${iso}T00:00:00Z`);
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** The foreign currencies of a group, in the order they came up (so each keeps its colour), then the default one. */
export function foreignCurrencies(g) {
  const seen = live(g).filter((e) => e.currency !== g.currency).sort((a, b) => a.date.localeCompare(b.date)).map((e) => e.currency);
  if (g.payCurrency && g.payCurrency !== g.currency) seen.push(g.payCurrency);
  return [...new Set(seen)];
}

/**
 * The days to show: from the group's first entry (`start`, null without entries) to today, at least 30 days. Every
 * day, or evenly spaced ones for a long time (at most 60 or so); `start` and today are always among them.
 */
export function plan(g, today) {
  const first = live(g).map((e) => e.date).sort()[0] ?? null;
  const start = first && (first > today ? today : first < FIRST_DAY ? FIRST_DAY : first);
  const month = iso(ms(today) - MIN_DAYS * DAY);
  const from = start && start < month ? start : month;
  const step = Math.ceil((ms(today) - ms(from)) / DAY / MAX_POINTS);
  const dates = [];
  for (let t = ms(from); t < ms(today); t += step * DAY) dates.push(iso(t));
  dates.push(today);
  return { start, dates };
}

/**
 * Per currency: { cur, points: [{ date, rate, pct }] }: units of `to` per 1 `cur`, and the change in % since `start`
 * (without one: since the first day). `tables`: { date: { CUR: units per 1 EUR } }; days without a rate are left out.
 */
export function series(tables, currencies, to, start) {
  const dates = Object.keys(tables).sort();
  return currencies.map((cur) => {
    const points = dates.filter((d) => tables[d][cur] && tables[d][to]).map((date) => ({ date, rate: tables[date][to] / tables[date][cur] }));
    const base = ((start && points.filter((p) => p.date <= start).at(-1)) || points[0])?.rate;
    return { cur, points: points.map((p) => ({ ...p, pct: (p.rate / base - 1) * 100 })) };
  });
}

/** How many units to name a price for: 100, or as many more as make at least 1 of the group currency (1000 JPY). */
export function unitsFor(rate) {
  let n = 100;
  while (n * rate < 1 && n < 1e8) n *= 10;
  return n;
}

/** Round steps for the axis: two to four lines within the values, at multiples of the step (so at 0 too). */
export function ticks(lo, hi) {
  const raw = (hi - lo) / 3;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((x) => x * p).find((x) => x >= raw * 0.999);
  const from = Math.ceil(lo / step);
  const to = Math.floor(hi / step);
  return { digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)), list: Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step) };
}
