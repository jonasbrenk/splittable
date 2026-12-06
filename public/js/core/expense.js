// Building expense and payment records. Pure functions, no DOM.
import { splitShares, rescale } from './split.js';

export function uid() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
}

/**
 * input: { id?, title, category, amount (cents, in `currency`), currency, rate, date, paidBy, split }
 * rate: units of the group currency per unit of `currency`.
 */
export function buildExpense(input, baseCurrency) {
  const id = input.id ?? uid();
  const foreign = input.currency !== baseCurrency;
  const base = foreign ? Math.round(input.amount * input.rate) : input.amount;
  const original = splitShares(input.amount, input.split, id);
  return {
    id,
    type: 'expense',
    title: input.title.trim(),
    category: input.category,
    amount: input.amount,
    currency: input.currency,
    rate: foreign ? input.rate : 1,
    base,
    date: input.date,
    paidBy: input.paidBy,
    split: input.split,
    shares: foreign ? rescale(original, base, id) : original,
    note: input.note?.trim() || '',
    photo: input.photo ?? null,
    deleted: false,
  };
}

/**
 * rate: units of the group currency per unit of `currency` (only when they differ).
 * exact: the amount in the group currency, when known exactly (a full settlement); otherwise amount × rate.
 */
export function buildPayment({ id, from, to, amount, currency, date, rate = 1, base: exact }, baseCurrency = currency) {
  const foreign = currency !== baseCurrency;
  const base = !foreign ? amount : (exact ?? Math.round(amount * rate));
  return {
    id: id ?? uid(),
    type: 'payment',
    title: '',
    category: null,
    amount,
    currency,
    rate: foreign ? rate : 1,
    base,
    date,
    paidBy: from,
    split: null,
    shares: { [to]: base },
    deleted: false,
  };
}

export const today = () => new Date().toLocaleDateString('sv-SE');
