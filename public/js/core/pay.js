// Payment details (PayPal.me name, IBAN): checked the same way in the app and on the server. Pure functions.

/** "paypal.me/Anna", "https://www.paypal.me/anna/", "@anna" → "anna"; "" → null; anything else → false. */
export function paypalName(input) {
  const s = String(input ?? '').trim().replace(/^https?:\/\//i, '').replace(/^(www\.)?paypal\.me\//i, '').replace(/^@/, '').replace(/\/+$/, '');
  if (!s) return null;
  return /^[A-Za-z0-9]{1,20}$/.test(s) ? s : false;
}

/** "de89 3704 0044 0532 0130 00" → "DE89370400440532013000" when the check digits are right; "" → null; else false. */
export function iban(input) {
  const s = String(input ?? '').replace(/[\s-]+/g, '').toUpperCase();
  if (!s) return null;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  // ISO 13616: country and check digits moved to the end, letters as numbers, remainder 1 when divided by 97.
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1 ? s : false;
}

/** In groups of four, as printed on cards. */
export const formatIban = (s) => s.replace(/(.{4})(?=.)/g, '$1 ');

// Currencies PayPal takes (a link with an amount in another one would fail).
const PAYPAL = new Set('AUD BRL CAD CNY CZK DKK EUR HKD HUF ILS JPY MYR MXN TWD NZD NOK PHP PLN GBP SGD SEK CHF THB USD'.split(' '));
const WHOLE = new Set(['HUF', 'JPY', 'TWD']); // no cents on PayPal

/** paypal.me link, with the amount when PayPal takes that currency. */
export function paypalLink(name, cents, currency) {
  if (!PAYPAL.has(currency)) return `https://paypal.me/${name}`;
  const amount = WHOLE.has(currency) ? String(Math.ceil(cents / 100)) : (cents / 100).toFixed(2);
  return `https://paypal.me/${name}/${amount}${currency}`;
}
