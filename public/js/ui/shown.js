// Balances in the currency the group shows them in. Everything is booked in the group currency and stays so; only
// the final amounts are converted here, at today's rate. 0 stays 0, and anything else never rounds to 0.
import { html } from './html.js';
import { latestRate } from '../core/rates.js';
import { currencySymbol, convertShown } from '../core/money.js';

/** { currency, of(cents), rate, converted, missing }: `of` turns group-currency cents into shown cents. */
export function shown(g) {
  const want = g.displayCurrency || g.currency;
  if (want === g.currency) return { currency: g.currency, of: (c) => c, rate: 1, converted: false, missing: null };
  const rate = latestRate(g.currency, want);
  // No rate on hand yet (first time offline): show the group currency rather than guess.
  if (!rate) return { currency: g.currency, of: (c) => c, rate: 1, converted: false, missing: want };
  return { currency: want, of: (c) => convertShown(c, rate), rate, converted: true, missing: null };
}

const rateText = (r) => r.toLocaleString('de-DE', { maximumSignificantDigits: 5 });

/** One quiet line under balances that are converted (or would be, but no rate is known yet). */
export function shownNote(g, s = shown(g)) {
  if (s.converted) {
    return html`<p class="fx-note">Zum heutigen Kurs umgerechnet · 1 ${currencySymbol(g.currency)} = ${rateText(s.rate)} ${currencySymbol(s.currency)}</p>`;
  }
  if (s.missing) return html`<p class="fx-note">Kurs für ${s.missing} gerade nicht verfügbar · Beträge in ${g.currency}</p>`;
  return '';
}
