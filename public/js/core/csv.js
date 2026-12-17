// Splitwise-style CSV: import (Splitwise export → our entries) and export (our group → the same format).
// Each row has the total and, per person, the net effect on their balance (paid minus share). Pure, no DOM.
import { CATEGORIES, category as categoryOf, suggestCategory } from './categories.js';

/** RFC 4180-ish: commas, quotes ("" inside quotes), CRLF/LF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const toCents = (v) => Math.round(parseFloat(String(v).replace(',', '.')) * 100);
const PAYMENT = /^(zahlung|payment)$/i;
// Optional extra column (not in Splitwise's own export): who paid. Anywhere after the first five columns.
const PAID_BY = /^(bezahlt von|gezahlt von|paid by)$/i;
// Extra columns of our own export (original amount and its rate): not people.
const EXTRA = /^(original|kurs|rate)$/i;
// Splitwise's own categories (German and English) → ours; our own names map back too (re-import of an export).
const CATEGORY_MAP = [
  ['stay', /hotel|unterkunft|miete|rent|hostel/i],
  ['flight', /flug|plane|flight/i],
  ['transport', /taxi|verkehr|transport|bus|zug|train|auto|car|benzin|gas|parken|parking/i],
  ['groceries', /lebensmittel|groceries|einkauf/i],
  ['food', /restaurant|essen|dining|food/i],
  ['drinks', /alkohol|liquor|getränk|drinks/i],
  ['fun', /unterhaltung|entertainment|freizeit|sport|film|movie|musik|music|spiel|game/i],
  ['cash', /bargeld|cash/i],
];
function mapCategory(name, title) {
  const own = CATEGORIES.find((c) => c.name.toLowerCase() === String(name).trim().toLowerCase());
  if (own) return own.id;
  return suggestCategory(title) ?? CATEGORY_MAP.find(([, re]) => re.test(name))?.[0] ?? 'other';
}

/**
 * Reads a Splitwise export. Returns { members: names, currency: the most used one, rows } or throws with a
 * German message. Rows: { date, title, category (Splitwise's), amount (cents), currency, nets: {name: cents} }.
 */
export function readSplitwise(text) {
  const [head, ...lines] = parseCsv(text);
  if (!head || head.length < 6) throw new Error('Keine Splitwise-CSV');
  const cols = head.map((n) => n.trim());
  const paidCol = cols.findIndex((n, i) => i >= 5 && PAID_BY.test(n));
  const memberCols = cols.map((n, i) => [n, i]).filter(([n, i]) => i >= 5 && i !== paidCol && n && !EXTRA.test(n));
  const members = memberCols.map(([n]) => n);
  if (!members.length) throw new Error('Keine Personen in der Datei');
  const rows = [];
  for (const l of lines) {
    if (!l || l.every((c) => !c.trim())) continue;
    const [date, title, cat, cost, currency] = l;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date?.trim()) || !cost?.trim() || !/^[A-Z]{3}$/.test(currency?.trim())) continue; // totals etc.
    rows.push({
      date: date.trim(),
      // Splitwise guards against spreadsheet formulas with a leading apostrophe.
      title: (title ?? '').replace(/^'/, '').trim() || 'Ausgabe',
      category: (cat ?? '').trim(),
      amount: toCents(cost),
      currency: currency.trim(),
      nets: Object.fromEntries(memberCols.map(([n, i]) => [n, toCents(l[i] || 0) || 0])),
      paidBy: paidCol >= 0 ? (l[paidCol] ?? '').trim() : '',
    });
  }
  if (!rows.length) throw new Error('Keine Einträge in der Datei');
  const count = {};
  for (const r of rows) count[r.currency] = (count[r.currency] ?? 0) + 1;
  const currency = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
  return { members, currency, rows };
}

/**
 * Turns rows into entries for the store, with member ids from `ids` (name → id):
 *   { kind: 'expense', input } (input as for store.saveExpense, rate still to be filled for other currencies)
 *   { kind: 'payment', from, to, amount, currency, date }
 * Rows without any effect (someone paid only for themselves) are left out and counted in `skipped`.
 */
export function toEntries(rows, ids) {
  const entries = [];
  let skipped = 0;
  for (const r of rows) {
    const nets = Object.entries(r.nets)
      .map(([n, v]) => [ids[n], v])
      .filter(([, v]) => v !== 0);
    if (!nets.length) {
      skipped++;
      continue;
    }
    const plus = nets.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const minus = nets.filter(([, v]) => v < 0);
    const isPayment = PAYMENT.test(r.category) || (/\b(zahlte|paid)\b/i.test(r.title) && plus.length === 1 && minus.length === 1);
    if (isPayment) {
      // Payment(s): whoever has + paid whoever has −; several are paired off greedily.
      const give = plus.map(([id, v]) => [id, v]);
      const get = minus.map(([id, v]) => [id, -v]);
      while (give.length && get.length) {
        const x = Math.min(give[0][1], get[0][1]);
        entries.push({ kind: 'payment', from: give[0][0], to: get[0][0], amount: x, currency: r.currency, date: r.date });
        give[0][1] -= x;
        get[0][1] -= x;
        if (!give[0][1]) give.shift();
        if (!get[0][1]) get.shift();
      }
      continue;
    }
    if (!plus.length) {
      skipped++;
      continue;
    }
    // One payer: as named in the file (if that person has a +), else the one with the largest +. Everyone with − carries exactly that as their share, the payer the
    // rest. Anyone else with + (several payers) gets there by a payment to the payer.
    const named = ids[r.paidBy];
    const [payer] = plus.find(([id]) => id === named) ?? plus[0];
    const others = plus.filter(([id]) => id !== payer);
    const values = Object.fromEntries(minus.map(([id, v]) => [id, -v]));
    const owe = minus.reduce((s, [, v]) => s - v, 0);
    let amount = r.amount;
    let own = amount - owe;
    if (own < 0) {
      // Total smaller than what the others owe (does not happen in a clean export): keep the balances right.
      own = 0;
      amount = owe;
    }
    if (own > 0) values[payer] = own;
    // Everyone carries the same: an equal split, as it was entered (only when exact to the cent, so balances stay).
    const parts = Object.values(values);
    const split = parts.length > 1 && parts.every((v) => v === parts[0]) && parts[0] * parts.length === amount
      ? { mode: 'equal', values: Object.fromEntries(Object.keys(values).map((id) => [id, 1])) }
      : { mode: 'exact', values };
    entries.push({
      kind: 'expense',
      input: {
        title: r.title.slice(0, 80),
        category: mapCategory(r.category, r.title),
        amount,
        currency: r.currency,
        rate: 1,
        date: r.date,
        paidBy: payer,
        split,
        note: '',
      },
    });
    for (const [id, v] of others) entries.push({ kind: 'payment', from: id, to: payer, amount: v, currency: r.currency, date: r.date });
  }
  return { entries, skipped };
}

// ---- export ----

const fmt = (cents) => (cents / 100).toFixed(2);
const cell = (v) => {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * The group as a Splitwise-style CSV (re-importable here and readable in any spreadsheet). Every amount in the group
 * currency, exactly as the balances count it, so the "Gesamtbilanz" line is the balances in the app. An entry in
 * another currency keeps its own amount and rate in the last two columns.
 */
export function groupCsv(g) {
  const members = g.members;
  const name = (id) => members.find((m) => m.id === id)?.name ?? '?';
  const lines = [['Datum', 'Beschreibung', 'Kategorie', 'Kosten', 'Währung', ...members.map((m) => m.name), 'Bezahlt von', 'Original', 'Kurs']];
  const total = Object.fromEntries(members.map((m) => [m.id, 0]));
  const live = g.expenses.filter((e) => !e.deleted).sort((a, b) => a.date.localeCompare(b.date));
  for (const e of live) {
    const net = Object.fromEntries(members.map((m) => [m.id, 0]));
    net[e.paidBy] += e.base;
    for (const [id, c] of Object.entries(e.shares)) net[id] -= c;
    for (const m of members) total[m.id] += net[m.id];
    const title = e.type === 'payment' ? `${name(e.paidBy)} zahlte ${name(Object.keys(e.shares)[0])}` : e.title;
    const cat = e.type === 'payment' ? 'Zahlung' : categoryOf(e.category).name;
    const foreign = e.currency !== g.currency || e.base !== e.amount;
    lines.push([
      e.date, title, cat, fmt(e.base), g.currency, ...members.map((m) => fmt(net[m.id])), name(e.paidBy),
      foreign ? `${fmt(e.amount)} ${e.currency}` : '', foreign && e.currency !== g.currency ? e.rate : '',
    ]);
  }
  lines.push([]);
  const today = new Date().toLocaleDateString('sv-SE');
  lines.push([today, 'Gesamtbilanz', ' ', ' ', g.currency, ...members.map((m) => fmt(total[m.id]))]);
  return `${lines.map((l) => l.map(cell).join(',')).join('\n')}\n`;
}
