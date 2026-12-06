// Exchange rates from our Worker (daily, 150+ currencies). The last answers are kept for offline use.
// Returns units of `to` per 1 unit of `from` (6 significant digits), or null if unknown (then it is typed in).

const KEY = 'sf-rates';
const memory = new Map();

function saved() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    return {};
  }
}

async function table(date) {
  if (memory.has(date)) return memory.get(date);
  const all = saved();
  try {
    const res = await fetch(`/api/rates?date=${date}`);
    if (!res.ok) throw new Error();
    const { eur } = await res.json();
    memory.set(date, eur);
    // Keep the latest table plus a few dates.
    const keep = Object.fromEntries([...Object.entries(all).filter(([k]) => k !== date).slice(-4), [date, eur]]);
    localStorage.setItem(KEY, JSON.stringify(keep));
    return eur;
  } catch {
    // Offline: same date if known, else the most recent table we have.
    return all[date] ?? Object.values(all).at(-1) ?? null;
  }
}

export async function getRate(from, to, date = new Date().toLocaleDateString('sv-SE')) {
  if (from === to) return 1;
  const eur = await table(date);
  if (!eur?.[from] || !eur?.[to]) return null;
  return Number((eur[to] / eur[from]).toPrecision(6));
}

// ---- today's rate, synchronously (for showing balances in another currency) ----

let fetchedAt = 0;
/** Fetches today's table at most every 10 minutes; announces a new one with the `sf-rates` event. */
function refreshToday() {
  if (Date.now() - fetchedAt < 600_000) return;
  fetchedAt = Date.now();
  const date = new Date().toLocaleDateString('sv-SE');
  const had = memory.has(date);
  table(date).then(() => {
    if (!had && memory.has(date)) dispatchEvent(new Event('sf-rates'));
  });
}

/**
 * Units of `to` per 1 `from` from the newest table on hand (today's, else the last one saved), or null when there is
 * none yet. Starts fetching today's table in the background.
 */
export function latestRate(from, to) {
  if (from === to) return 1;
  refreshToday();
  const date = new Date().toLocaleDateString('sv-SE');
  const eur = memory.get(date) ?? Object.entries(saved()).sort(([a], [b]) => a.localeCompare(b)).at(-1)?.[1];
  if (!eur?.[from] || !eur?.[to]) return null;
  return Number((eur[to] / eur[from]).toPrecision(6));
}
