// Exchange rates from our Worker (daily, 150+ currencies). The last tables are kept on the device for offline use.
// A table: { date, eur } with `date` the day it is for (asked for today, it may be yesterday's: the newest published).
// Rates are units of `to` per 1 unit of `from` (6 significant digits), computed exactly like the server does.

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
