// Money helpers. All amounts are integer cents.

const NAMES = new Intl.DisplayNames('de', { type: 'currency' });
export const currencyName = (c) => NAMES.of(c);

/** Every currency code the browser knows, including historical ones: only to validate stored data. */
export const KNOWN_CURRENCIES = Intl.supportedValuesOf('currency');

// Currencies in use today (ISO 4217, Nov 2026), each with a daily rate from our Worker. Not: replaced ones
// (Mark, Schilling, Gulden, BGN since the euro in 2026 …), fund codes, precious metals, crypto.
const ACTIVE = `AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF
  CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL
  HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL
  MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON
  RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH
  UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG`.split(/\s+/);

/** Currencies to choose from: current ones with a German name, sorted by name. */
export const CURRENCIES = ACTIVE.filter((c) => NAMES.of(c) !== c).sort((a, b) =>
  NAMES.of(a).localeCompare(NAMES.of(b), 'de'),
);

const cache = new Map();
/** Short local symbols ("S/", "€", "$"). A bare "$" is kept for USD only; other dollars/pesos show the code. */
function formatter(currency) {
  if (!cache.has(currency)) {
    const narrow = new Intl.NumberFormat('de-DE', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' });
    const sym = narrow.formatToParts(0).find((p) => p.type === 'currency')?.value;
    const ambiguous = sym === '$' && currency !== 'USD';
    cache.set(currency, ambiguous ? new Intl.NumberFormat('de-DE', { style: 'currency', currency, currencyDisplay: 'code' }) : narrow);
  }
  return cache.get(currency);
}

/** 1234 → "12,34 €". With sign: "+12,34 €" / "−12,34 €". */
export function formatMoney(cents, currency, { sign = false } = {}) {
  const text = formatter(currency).format(Math.abs(cents) / 100);
  if (!sign || cents === 0) return cents < 0 && !sign ? `−${text}` : text;
  return `${cents > 0 ? '+' : '−'}${text}`;
}

const plain = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 1234 → "12,34" */
export function formatAmount(cents) {
  return plain.format(cents / 100);
}

export function currencySymbol(currency) {
  const part = formatter(currency).formatToParts(0).find((p) => p.type === 'currency');
  return part ? part.value : currency;
}

/** "12,5" / "12.50" / "1.234,56" → cents, or null if not a positive amount. */
export function parseAmount(input) {
  let s = String(input).replace(/[\s€$]/g, '');
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = lastComma > lastDot ? ',' : '.';
    s = s.split(dec === ',' ? '.' : ',').join('').replace(dec, '.');
  } else if (lastComma >= 0) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  if (!/^\d*\.?\d{0,2}$/.test(s) || s === '.') return null;
  const cents = Math.round(parseFloat(s) * 100);
  return Number.isFinite(cents) ? cents : null;
}

/** Group-currency cents shown in another currency at `rate`: 0 stays 0, anything else never rounds to 0. */
export function convertShown(cents, rate) {
  if (cents === 0) return 0;
  return Math.sign(cents) * Math.max(1, Math.round(Math.abs(cents) * rate));
}
