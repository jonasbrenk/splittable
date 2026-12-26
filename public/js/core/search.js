// Finding entries of a group by what someone types: title, note, category, person or amount. Pure, no DOM.
import { category } from './categories.js';

/** Lower case, without accents: "Café" is found by "cafe". */
export const norm = (s) => String(s).toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const plain = (cents) => (cents / 100).toFixed(2);

/** What to compare amounts with ("1.234,5" → "1234.5"), or null when `word` is no number. */
function amountOf(word) {
  const s = word.replace(/[€$]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  return /^\d+(\.\d{0,2})?$/.test(s) ? s : null;
}

/** "25" finds 25,00 and 25,90 but not 250; with decimals as far as typed: "25,9" finds 25,90. */
const hasAmount = (cents, typed) => (typed.includes('.') ? plain(cents).startsWith(typed) : plain(cents).split('.')[0] === typed);

/**
 * A test for entries, `(entry) => boolean`: every word of `query` must fit somewhere ("hostel ben"). `nameOf(id)`: the
 * names a member goes by, e.g. "Du Anna".
 */
export function matcher(query, nameOf) {
  const words = norm(query).split(/\s+/).filter((w) => w && w !== '€').map((w) => ({ w, amount: amountOf(w) }));
  return (e) => {
    const people = [e.paidBy, ...(e.type === 'payment' ? Object.keys(e.shares) : [])].map(nameOf);
    const text = norm([e.type === 'payment' ? 'Zahlung' : `${e.title} ${category(e.category).name}`, e.note ?? '', ...people].join(' '));
    return words.every(({ w, amount }) => text.includes(w) || (amount !== null && (hasAmount(e.amount, amount) || hasAmount(e.base, amount))));
  };
}
