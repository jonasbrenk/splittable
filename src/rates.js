// Daily exchange rates (150+ currencies, incl. PEN) from a free open dataset, with a mirror as fallback.
// Cached at the edge per day; the app only ever talks to this Worker.

const SOURCES = [
  (d) => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${d}/v1/currencies/eur.min.json`,
  (d) => `https://${d}.currency-api.pages.dev/v1/currencies/eur.min.json`,
];

async function fetchRates(date) {
  for (const url of SOURCES) {
    try {
      const r = await fetch(url(date), { cf: { cacheTtl: 3600 } });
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

/** The rate table of a date (missing or future: latest), as served by GET /api/rates; cached at the edge. */
async function cached(origin, ctx, day) {
  const today = new Date().toISOString().slice(0, 10);
  let date = day ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= today || date < '2024-03-02') date = 'latest';

  const cache = caches.default;
  const key = new Request(`${origin}/api/rates/${date}${date === 'latest' ? `-${today}` : ''}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const data = (await fetchRates(date)) ?? (date !== 'latest' ? await fetchRates('latest') : null);
  if (!data) return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const res = new Response(JSON.stringify(data), {
    headers: {
      'content-type': 'application/json',
      'cache-control': date === 'latest' ? 'public, max-age=21600' : 'public, max-age=2592000, immutable',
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
 * The rates for a change of group currency, from the same tables the app gets: { date: { CUR: units of `to` per 1 CUR } }
 * for the pairs in `wanted` (same shape, values ignored), computed exactly like the app does (rates.js). Null when a
 * table is unavailable.
 */
export async function ratesInto(origin, ctx, to, wanted) {
  const out = {};
  for (const [date, list] of Object.entries(wanted ?? {}).slice(0, 2000)) {
    if (!list || typeof list !== 'object') continue;
    const res = await cached(origin, ctx, date);
    if (!res.ok) return null;
    const { eur } = await res.json();
    out[date] = {};
    for (const cur of Object.keys(list)) {
      if (eur[cur] && eur[to]) out[date][cur] = Number((eur[to] / eur[cur]).toPrecision(6));
    }
  }
  return out;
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
 * Puts the rate of its day into every entry of an op in another currency than the group's (`op.ccy`, which the op is
 * refused without matching, see ops.js): typed-in or stale rates from the app never count. False when a table is
 * unavailable (the app sends the op again later). Ops without `ccy` (older apps) keep their rate.
 */
export async function fillRates(origin, ctx, op) {
  const to = op?.ccy;
  if (typeof to !== 'string') return true;
  const inputs = op.type === 'expense.save' || op.type === 'payment.add' ? [op.input] : op.type === 'import' && Array.isArray(op.entries) ? op.entries.map((x) => x?.input) : [];
  const tables = new Map();
  for (const i of inputs) {
    if (!i || typeof i !== 'object') continue;
    delete i.rateDate;
    if (typeof i.currency !== 'string' || i.currency === to || typeof i.date !== 'string') continue;
    if (!tables.has(i.date)) {
      const res = await cached(origin, ctx, i.date);
      if (!res.ok) return false;
      tables.set(i.date, await res.json());
    }
    const { date, eur } = tables.get(i.date);
    if (!eur[i.currency] || !eur[to]) continue;
    i.rate = Number((eur[to] / eur[i.currency]).toPrecision(6));
    // Today's entries get the newest table there is (often yesterday's): which one, so that a change of group currency
    // later uses the very same table (rebase.js), not the one published for the entry's date afterwards.
    if (date !== i.date) i.rateDate = date;
  }
  return true;
}
