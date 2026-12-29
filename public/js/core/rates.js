// Exchange rates from our Worker (daily, 150+ currencies). The last tables are kept on the device for offline use.
// A table: { date, eur } with `date` the day it is for (asked for today, it may be yesterday's: the newest published).
// Rates are units of `to` per 1 unit of `from` (6 significant digits), computed exactly like the server does.

import { api } from '../api.js';

const KEY = 'sf-rates';
const memory = new Map(); // asked-for date → table

const local = () => new Date().toLocaleDateString('sv-SE');
const rate = (eur, from, to) => (eur?.[from] && eur?.[to] ? Number((eur[to] / eur[from]).toPrecision(6)) : null);

/** Saved tables by asked-for date (older saves without their own date are left out). */
function saved() {
  try {
    const all = JSON.parse(localStorage.getItem(KEY)) ?? {};
    return Object.fromEntries(Object.entries(all).filter(([, t]) => t?.eur && typeof t.date === 'string'));
  } catch {
    return {};
  }
}

async function table(date, strict = false) {
  // A table for another day than asked (today's not published yet) is asked for again after 10 minutes.
  const m = memory.get(date);
  if (m && (m.date === date || Date.now() - m.at < 600_000)) return m;
  const all = saved();
  try {
    const res = await fetch(`/api/rates?date=${date}`);
    if (!res.ok) throw new Error();
    const { date: day, eur } = await res.json();
    const t = { date: day ?? date, eur };
    memory.set(date, { ...t, at: Date.now() });
    // Keep the latest table plus a few dates.
    const keep = Object.fromEntries([...Object.entries(all).filter(([k]) => k !== date).slice(-4), [date, t]]);
    localStorage.setItem(KEY, JSON.stringify(keep));
    return t;
  } catch {
    // Offline: same date if known, else (unless `strict`) the most recent table we have.
    return m ?? all[date] ?? (strict ? null : newest(all) ?? null);
  }
}

const newest = (all) => Object.entries(all).sort(([a], [b]) => a.localeCompare(b)).at(-1)?.[1];

export async function getRate(from, to, date = local()) {
  if (from === to) return 1;
  return rate((await table(date))?.eur, from, to);
}

// ---- synchronously, from the tables on hand ----

let fetchedAt = 0;
/** Fetches today's table at most every 10 minutes. */
function refreshToday() {
  if (Date.now() - fetchedAt < 600_000) return;
  fetchedAt = Date.now();
  table(local()).catch(() => {});
}

/**
 * Units of `to` per 1 `from` from the newest table on hand (today's, else the last one saved), or null when there is
 * none yet. Starts fetching today's table in the background.
 */
export function latestRate(from, to) {
  if (from === to) return 1;
  refreshToday();
  return rate((memory.get(local()) ?? newest(saved()))?.eur, from, to);
}

const weekBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);

/**
 * The rate an entry of `date` is booked with, from a table on hand (works offline): { rate, rateDate }, or null when
 * there is none fit (then the server puts it in). An entry of today or yesterday takes the newest table up to its date
 * (at most a week older); an older one only its own day's. The server checks it against that very table
 * (src/rates.js fillRates), so the balance shown at once is the final one.
 */
export function bookedRate(from, to, date) {
  const tables = [...Object.values(saved()), ...memory.values()].filter((t) => t.date <= date && t.date >= weekBefore(date));
  const own = tables.find((t) => t.date === date);
  const recent = date >= new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE');
  const t = own ?? (recent ? tables.sort((a, b) => b.date.localeCompare(a.date))[0] : null);
  const r = rate(t?.eur, from, to);
  return r ? { rate: r, rateDate: t.date } : null;
}

/**
 * The rates for a change of group currency (see rebase.js): { rates: { date: { CUR: units of `to` per 1 CUR } },
 * tables: { date: date of the table used, where that day's own is not out yet } }, or null when one is not available
 * (offline). The server puts in the same itself (src/rates.js ratesInto).
 */
export async function ratesFor(needed, to) {
  const rates = {};
  const tables = {};
  const dates = Object.entries(needed);
  const got = await Promise.all(dates.map(([date]) => table(date, true)));
  for (const [i, [date, list]] of dates.entries()) {
    rates[date] = {};
    for (const cur of list) {
      const r = rate(got[i]?.eur, cur, to);
      if (!r) return null;
      rates[date][cur] = r;
    }
    if (got[i].date !== date) tables[date] = got[i].date;
  }
  return { rates, tables };
}

// ---- many days (views/history.js) ----

const PAST = 'sf-rates-past'; // { date: { CUR: units per 1 EUR, or null: not in that day's table } }: a day's never change
const PER_REQUEST = 12;
const asked = new Map(); // date|currencies → when: a day without a table of its own is not asked for all the time

function past() {
  try {
    return JSON.parse(localStorage.getItem(PAST)) ?? {};
  } catch {
    return {};
  }
}

const has = (t, currencies) => !!t && currencies.every((c) => c in t);

/** What is on hand of the rates of these days: { date: { CUR: … } } (also a newer day's than asked, see below). */
export function pastRates(dates, currencies) {
  const all = past();
  return Object.fromEntries(Object.entries(all).filter(([d, t]) => d >= dates[0] && d <= dates.at(-1) && has(t, currencies)));
}

/** Loads the days missing; true when something new came. Throws when offline. */
export async function loadPastRates(dates, currencies) {
  const all = past();
  const key = (d) => `${d}|${currencies}`;
  const missing = dates.filter((d) => !has(all[d], currencies) && Date.now() - (asked.get(key(d)) ?? 0) > 600_000);
  if (!missing.length) return false;
  const parts = [];
  for (let i = 0; i < missing.length; i += PER_REQUEST) parts.push(missing.slice(i, i + PER_REQUEST));
  const got = await Promise.allSettled(parts.map((p) => api(`/rates/history?dates=${p}&cur=${currencies}`)));
  const next = past();
  let any = false;
  got.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    any = true;
    for (const d of parts[i]) if (!r.value.failed.includes(d)) asked.set(key(d), Date.now());
    for (const [d, t] of Object.entries(r.value.tables)) next[d] = { ...next[d], ...t };
  });
  if (!any) throw got[0].reason;
  const keep = Object.entries(next).sort(([a], [b]) => a.localeCompare(b)).slice(-1000);
  try {
    localStorage.setItem(PAST, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    /* full */
  }
  return true;
}

// ---- one pair over a long time (views/converter.js) ----

const pairs = new Map(); // A|B|range → { points, at }, A < B: the other direction is its inverse

/**
 * The rates of a pair over a range: [[date, units of `to` per 1 `from`], …], oldest first, the last one today's.
 * Calls `done` with them (null: not available) and returns true when that was right away, from memory.
 */
export function pairRates(from, to, range, done) {
  const turned = from > to;
  const [a, b] = turned ? [to, from] : [from, to];
  const key = `${a}|${b}|${range}`;
  const give = (points) => done(turned ? points.map(([d, r]) => [d, 1 / r]) : points);
  const known = pairs.get(key);
  if (known && Date.now() - known.at < 3_600_000) {
    give(known.points);
    return true;
  }
  api(`/rates/pair?from=${a}&to=${b}&range=${range}`).then(
    ({ points }) => {
      pairs.set(key, { points, at: Date.now() });
      give(points);
    },
    () => (known ? give(known.points) : done(null)),
  );
  return false;
}
