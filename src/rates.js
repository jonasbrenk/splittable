// Daily exchange rates (150+ currencies, incl. PEN) from a free open dataset, with a mirror as fallback.
// Cached at the edge per day; the app only ever talks to this Worker.

const SOURCES = [
  (d) => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${d}/v1/currencies/eur.min.json`,
  (d) => `https://${d}.currency-api.pages.dev/v1/currencies/eur.min.json`,
];

async function fetchRates(date) {
  for (const url of SOURCES) {
    try {
      // Not found (a day not published yet) is never cached; `latest` only briefly (it moves on every day).
      const r = await fetch(url(date), { cf: { cacheTtlByStatus: { '200-299': date === 'latest' ? 300 : 3600, '400-599': 0 } } });
      if (!r.ok) continue;
      const data = await r.json();
      if (!data?.eur?.pen) continue;
      // Keep the 3-letter ISO codes only, upper case: units per 1 EUR.
      const eur = {};
      for (const [k, v] of Object.entries(data.eur)) if (/^[a-z]{3}$/.test(k) && v > 0) eur[k.toUpperCase()] = v;
      return { date: data.date, eur };
    } catch {
      /* next source */
    }
  }
  return null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FIRST_DAY = '2024-03-02';
const weekBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
const rate = (eur, from, to) => (eur?.[from] && eur?.[to] ? Number((eur[to] / eur[from]).toPrecision(6)) : null);

/** The rate table of a date (missing or future: latest), as served by GET /api/rates; cached at the edge. */
async function cached(origin, ctx, day) {
  const today = new Date().toISOString().slice(0, 10);
  let date = day ?? today;
  if (!DAY.test(date) || date >= today || date < FIRST_DAY) date = 'latest';

  const cache = caches.default;
  const key = new Request(`${origin}/api/rates/${date}${date === 'latest' ? `-${today}` : ''}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  // For today: today's own table as soon as it is published (`latest` can lag behind by hours), else the newest.
  const data = (await fetchRates(date === 'latest' ? today : date)) ?? (await fetchRates('latest'));
  if (!data) return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
  // A table of the day asked for never changes. Another one (today's not out yet) is asked for again in 10 minutes.
  const own = data.date === (date === 'latest' ? today : date);
  const res = new Response(JSON.stringify(data), {
    headers: {
      'content-type': 'application/json',
      'cache-control': !own ? 'public, max-age=600' : date === 'latest' ? 'public, max-age=86400' : 'public, max-age=2592000, immutable',
    },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

/** GET /api/rates?date=YYYY-MM-DD (missing or future: latest). */
export async function rates(request, ctx) {
  const url = new URL(request.url);
  return cached(url.origin, ctx, url.searchParams.get('date'));
}

/**
 * GET /api/rates/history?dates=…&cur=…: a few currencies on up to 12 days (more would be too many requests at once):
 * { tables: { date: { CUR: units per 1 EUR, null: none } }, failed: [dates to ask for again] }. A day without a table
 * of its own (today's not out yet) brings the newest one, under that one's date.
 */
export async function history(request, ctx) {
  const url = new URL(request.url);
  const list = (name) => [...new Set((url.searchParams.get(name) ?? '').split(','))];
  const dates = list('dates');
  const currencies = list('cur');
  if (dates.length > 12 || currencies.length > 50 || !dates.every((d) => DAY.test(d) && d >= FIRST_DAY) || !currencies.every((c) => /^[A-Z]{3}$/.test(c))) return null;
  const tables = {};
  const failed = [];
  await Promise.all(
    dates.map(async (d) => {
      const res = await cached(url.origin, ctx, d).catch(() => null);
      if (!res?.ok) return failed.push(d);
      const t = await res.json();
      tables[t.date] = Object.fromEntries(currencies.map((c) => [c, t.eur[c] ?? null]));
    }),
  );
  return { tables, failed };
}

// How far back a pair can be shown, in days. The daily tables above start in 2024 and would take one request a day, so
// this comes from Frankfurter (central banks' rates, open source, no key): a whole series in one request.
const RANGES = { '1w': 7, '1m': 30, '6m': 182, '1y': 365, '5y': 1826, '10y': 3652 };
const MAX_POINTS = 180;

/**
 * GET /api/rates/pair?from=EUR&to=PEN&range=1y: { points: [[date, units of `to` per 1 `from`], …] }, oldest first,
 * evenly thinned out, always with the newest. `points` is null when the source is down; null when the request is wrong.
 */
export async function pair(request, ctx) {
  const url = new URL(request.url);
  const [from, to, range] = ['from', 'to', 'range'].map((k) => url.searchParams.get(k) ?? '');
  if (![from, to].every((c) => /^[A-Z]{3}$/.test(c)) || from === to || !Object.hasOwn(RANGES, range)) return null;
  const today = new Date().toISOString().slice(0, 10);
  const cache = caches.default;
  const key = new Request(`${url.origin}/api/rates/pair/${from}-${to}-${range}-${today}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const start = new Date(Date.parse(today) - RANGES[range] * 86_400_000).toISOString().slice(0, 10);
  let rows;
  try {
    const r = await fetch(`https://api.frankfurter.dev/v2/rates?from=${start}&base=${from}&quotes=${to}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { points: null };
    rows = (await r.json()).filter((x) => DAY.test(x?.date) && x.rate > 0);
  } catch {
    return { points: null };
  }
  const step = Math.ceil(rows.length / MAX_POINTS);
  const points = rows.filter((_, i) => (rows.length - 1 - i) % step === 0).map((x) => [x.date, x.rate]);
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify({ points }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=10800' } })));
  return { points };
}

/**
 * The rates for a change of group currency, from the same tables the app gets: { rates: { date: { CUR: units of `to`
 * per 1 CUR } }, tables: { date: date of the table used, where that day's own was not out yet } } for the pairs in
 * `wanted` (same shape, values ignored), computed exactly like the app does (rates.js). Null when a table is
 * unavailable.
 */
export async function ratesInto(origin, ctx, to, wanted) {
  const rates = {};
  const tables = {};
  for (const [date, list] of Object.entries(wanted ?? {}).slice(0, 2000)) {
    if (!list || typeof list !== 'object' || !DAY.test(date)) continue;
    const res = await cached(origin, ctx, date);
    if (!res.ok) return null;
    const t = await res.json();
    rates[date] = {};
    for (const cur of Object.keys(list)) {
      const r = rate(t.eur, cur, to);
      if (r) rates[date][cur] = r;
    }
    if (t.date !== date) tables[date] = t.date;
  }
  return { rates, tables };
}

/**
 * An entry made for another group currency than the current one (offline, while someone changed it) is booked in the
 * current one: amounts and split are in the entry's own currency, so only its rate (and an exact settling amount) go.
 */
export function retarget(op, to) {
  const inputs = op?.type === 'expense.save' || op?.type === 'payment.add' ? [op.input] : op?.type === 'import' && Array.isArray(op.entries) ? op.entries.map((x) => x?.input) : null;
  if (!inputs || typeof op.ccy !== 'string' || typeof to !== 'string' || op.ccy === to) return;
  op.ccy = to;
  for (const i of inputs) {
    if (!i || typeof i !== 'object') continue;
    delete i.rate;
    delete i.base;
  }
}

/**
 * Makes sure every entry of an op in another currency than the group's (`op.ccy`, which the op is refused without
 * matching, see ops.js) has a rate from one of our tables: the app's own when a real table gives it, else the one of
 * its day. Typed-in or made-up rates never count. False when a table is unavailable (the app sends the op again
 * later). Ops without `ccy` (older apps) keep their rate.
 */
export async function fillRates(origin, ctx, op) {
  const to = op?.ccy;
  if (typeof to !== 'string') return true;
  const inputs = op.type === 'expense.save' || op.type === 'payment.add' ? [op.input] : op.type === 'import' && Array.isArray(op.entries) ? op.entries.map((x) => x?.input) : [];
  const tables = new Map();
  const table = async (date) => {
    if (!tables.has(date)) {
      const res = await cached(origin, ctx, date);
      tables.set(date, res.ok ? await res.json() : null);
    }
    return tables.get(date);
  };
  for (const i of inputs) {
    if (!i || typeof i !== 'object') continue;
    const claimed = typeof i.rate === 'number' ? (i.rateDate ?? i.date) : null;
    delete i.rateDate;
    if (typeof i.currency !== 'string' || i.currency === to || typeof i.date !== 'string' || !DAY.test(i.date)) continue;
    // Booked by the app with a table it had (also offline, see public/js/core/rates.js bookedRate): kept when that
    // very table gives this rate and is at most a week older than the entry. So the balance shown at once stays.
    if (typeof claimed === 'string' && DAY.test(claimed) && claimed <= i.date && claimed >= weekBefore(i.date)) {
      const t = await table(claimed);
      if (!t) return false;
      if (t.date === claimed && rate(t.eur, i.currency, to) === i.rate) {
        if (claimed !== i.date) i.rateDate = claimed;
        continue;
      }
    }
    // Otherwise the table of its date (for today: the newest there is, often yesterday's).
    const t = await table(i.date);
    if (!t) return false;
    delete i.rate;
    const r = rate(t.eur, i.currency, to);
    if (!r) continue;
    i.rate = r;
    // Which table, so that a change of group currency later uses the very same one (rebase.js), not the one published
    // for the entry's date afterwards.
    if (t.date !== i.date) i.rateDate = t.date;
  }
  return true;
}
