// The currency converter's numbers (views/converter.js). Pure.

/** "1.234,5" / "12.50" / "0,02" → number, or null when it is none (yet). */
export function parseNumber(input) {
  let s = String(input).replace(/\s/g, '');
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replaceAll('.', '').replace(',', '.') : s.replaceAll(',', '');
  else if (comma >= 0) s = s.replace(',', '.');
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replaceAll('.', '');
  return /^(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
}

const digits = new Map();
const digitsOf = (cur) => {
  if (!digits.has(cur)) digits.set(cur, new Intl.NumberFormat('de-DE', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits);
  return digits.get(cur);
};

/** An amount as shown in a field: with the currency's decimals; below 1 at least three digits that count. */
export function formatNumber(v, cur) {
  const d = digitsOf(cur);
  if (v > 0 && v < 1) return v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, 2 - Math.floor(Math.log10(v))) });
  return v.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
}

/** How many units to name a rate for, so that it is not a tiny number: 1 EUR, 100 JPY, 10.000 VND. */
export function unitsOf(rate) {
  let n = 1;
  while (n * rate < 0.1 && n < 1e8) n *= 10;
  return n;
}
