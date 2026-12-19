// Group changes as operations. The same code runs on the phone (instantly, also offline)
// and on the server (authoritative). Pure: no DOM, no storage.
import { buildExpense, buildPayment } from './expense.js';
import { checkSplit } from './split.js';
import { KNOWN_CURRENCIES } from './money.js';
import { CATEGORIES } from './categories.js';
import { rebase } from './rebase.js';

const ID = /^[a-z0-9]{6,32}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COLORS = ['terracotta', 'ocean', 'forest', 'plum', 'sun', 'rose', 'teal', 'slate'];
const MAX_CENTS = 1e11;

export class OpError extends Error {}
const fail = (msg) => {
  throw new OpError(msg);
};
const need = (ok, msg) => ok || fail(msg);

const text = (v, max) => {
  need(typeof v === 'string', 'text');
  const t = v.trim().replace(/\s+/g, ' ');
  need(t.length > 0 && t.length <= max, 'text length');
  return t;
};
const photo = (v) => need(v === null || (typeof v === 'string' && v.length < 3_000_000 && /^(data:image\/(jpeg|png|webp);base64,|\/api\/groups\/[a-z0-9]+\/photos\/[a-f0-9]{20}$)/.test(v)), 'photo') && v;
const cents = (v) => need(Number.isInteger(v) && v > 0 && v <= MAX_CENTS, 'amount') && v;
const member = (g, id) => g.members.find((m) => m.id === id) ?? fail('member');

/** A fresh, empty group document. */
export function newGroup({ id, name, emoji, color, photo: p = null, currency, members, at }) {
  need(ID.test(id), 'id');
  need(Array.isArray(members) && members.length > 0 && members.length <= 50, 'members');
  need(KNOWN_CURRENCIES.includes(currency), 'currency');
  need(COLORS.includes(color), 'color');
  return {
    id,
    name: text(name, 60),
    emoji: text(emoji, 16),
    color,
    photo: photo(p),
    currency,
    simplify: true,
    members: members.map((m) => (need(ID.test(m.id), 'member id'), { id: m.id, name: text(m.name, 40), archived: false })),
    expenses: [],
    log: [],
    createdAt: at,
  };
}

// A rate (units of the group currency per unit of the entry's) comes from the server (src/rates.js puts in the rate of
// the entry's day). The app sends none: until the server has it, an entry in another currency is pending (counts 0).
// `strict` (on the server): required.
const rateFor = (g, currency, r, strict) => {
  if (currency === g.currency) return 1;
  if (r == null) return need(!strict, 'rate') && null;
  return need(typeof r === 'number' && r > 0 && r < 1e7, 'rate') && r;
};

function expenseInput(g, i, strict) {
  need(i && typeof i === 'object', 'input');
  need(ID.test(i.id), 'id');
  need(CATEGORIES.some((c) => c.id === i.category), 'category');
  need(KNOWN_CURRENCIES.includes(i.currency), 'currency');
  need(DATE.test(i.date), 'date');
  const rate = rateFor(g, i.currency, i.rate, strict);
  need(i.rateDate === undefined || DATE.test(i.rateDate), 'rateDate');
  member(g, i.paidBy);
  const s = i.split;
  need(s && ['equal', 'exact', 'percent', 'shares'].includes(s.mode) && s.values && typeof s.values === 'object', 'split');
  for (const [id, v] of Object.entries(s.values)) {
    member(g, id);
    need(typeof v === 'number' && Number.isFinite(v) && v >= 0, 'split value');
  }
  const amount = cents(i.amount);
  need(checkSplit(amount, s).ok, 'split sum');
  return {
    id: i.id,
    title: text(i.title, 80),
    category: i.category,
    amount,
    currency: i.currency,
    rate,
    date: i.date,
    ...(i.rateDate ? { rateDate: i.rateDate } : {}),
    paidBy: i.paidBy,
    split: { mode: s.mode, values: s.values },
    note: typeof i.note === 'string' ? i.note.slice(0, 1000) : '',
    photo: photo(i.photo ?? null),
  };
}

function log(g, op, actor, action, expenseId, extra) {
  g.log.push({ id: op.id, at: op.at, by: actor, action, expenseId, ...extra });
}

function paymentInput(g, i, strict) {
  need(ID.test(i.id) && !g.expenses.some((e) => e.id === i.id), 'id');
  need(i.from !== i.to, 'same person');
  member(g, i.from);
  member(g, i.to);
  need(DATE.test(i.date), 'date');
  // Own currency optional (default: the group's); then `rate` = group currency per unit, as for expenses.
  const currency = i.currency ?? g.currency;
  need(KNOWN_CURRENCIES.includes(currency), 'currency');
  const amount = cents(i.amount);
  const exactGiven = currency !== g.currency && i.base !== undefined;
  let rate = rateFor(g, currency, i.rate, strict && !exactGiven);
  // `base`: the exact amount in the group currency it settles (a full settlement in another currency), so the debt
  // closes to the cent whatever the rounding. Must agree with the rate within 25 % (rates may be a few days old),
  // plus the rounding of the paid amount to whole cents (decisive for tiny leftovers: 0.01 PEN paid as 0.01 €).
  let base;
  if (exactGiven) {
    base = cents(i.base);
    if (rate === null) rate = Number((base / amount).toPrecision(6));
    else need(Math.abs(base - amount * rate) <= amount * rate * 0.25 + rate + 1, 'base');
  }
  // `full`: paid as the whole open amount ("alles ausgeglichen"); a change of currency keeps it settled (rebase.js).
  need(i.rateDate === undefined || DATE.test(i.rateDate), 'rateDate');
  return buildPayment({ id: i.id, from: i.from, to: i.to, amount, currency, rate, base, date: i.date, rateDate: i.rateDate, full: i.full === true }, g.currency);
}

/**
 * Applies `op` to group `g` (mutates). `actor` is the member id of whoever made the change.
 * Throws OpError when the op is invalid; then `g` is unchanged. `strict`: on the server (rates required).
 */
export function apply(g, op, actor, strict = false) {
  need(op && ID.test(op.id) && typeof op.at === 'string', 'op');
  // Amounts and rates in an op are meant for the group currency it was made in (`ccy`). Made before someone changed
  // it (offline), they would be booked wrongly: refused.
  if (op.ccy !== undefined) need(op.ccy === g.currency, 'currency changed');
  switch (op.type) {
    case 'group.update': {
      const p = op.patch ?? {};
      const next = {};
      if ('name' in p) next.name = text(p.name, 60);
      if ('emoji' in p) next.emoji = text(p.emoji, 16);
      if ('color' in p) next.color = need(COLORS.includes(p.color), 'color') && p.color;
      if ('photo' in p) next.photo = photo(p.photo);
      if ('simplify' in p) next.simplify = !!p.simplify;
      // The group currency is what every entry is booked in. With entries it changes only by 'group.currency'.
      // Payments can default to another currency.
      if ('currency' in p && p.currency !== g.currency) {
        need(KNOWN_CURRENCIES.includes(p.currency), 'currency');
        need(g.expenses.length === 0, 'currency locked');
        next.currency = p.currency;
      }
      const other = (v) => need(v === null || KNOWN_CURRENCIES.includes(v), 'currency') && v;
      if ('payCurrency' in p) next.payCurrency = other(p.payCurrency);
      Object.assign(g, next);
      // The group currency itself is stored as "none": the default.
      if (g.payCurrency === g.currency) g.payCurrency = null;
      return;
    }
    case 'group.currency': {
      // Every entry booked again in `to` from its own amount at the rate of its day (see rebase.js). The server puts in
      // the rates itself, and `tables` where a day's table was not out yet (index.js); `from` makes sure nobody changed
      // the currency in the meantime.
      need(op.from === g.currency, 'currency changed');
      need(KNOWN_CURRENCIES.includes(op.to) && op.to !== g.currency, 'currency');
      need(op.rates && typeof op.rates === 'object', 'rates');
      const tables = op.tables ?? {};
      need(typeof tables === 'object' && Object.entries(tables).every(([k, v]) => DATE.test(k) && DATE.test(v)), 'tables');
      let expenses;
      try {
        expenses = rebase(g, op.to, op.rates, tables);
      } catch {
        fail('rates');
      }
      g.expenses = expenses;
      g.currency = op.to;
      if (g.payCurrency === g.currency) g.payCurrency = null;
      log(g, op, actor, 'currency', null, { from: op.from, to: op.to });
      return;
    }
    case 'member.add': {
      need(ID.test(op.member?.id) && !g.members.some((m) => m.id === op.member.id), 'member id');
      need(g.members.length < 50, 'too many');
      g.members.push({ id: op.member.id, name: text(op.member.name, 40), archived: false });
      return;
    }
    case 'member.update': {
      const m = member(g, op.memberId);
      const p = op.patch ?? {};
      need(!('name' in p) || !m.claimed, 'claimed'); // with an account: the account's name
      const name = 'name' in p ? text(p.name, 40) : m.name;
      if ('archived' in p) need(!p.archived || m.id !== actor, 'self');
      m.name = name;
      if ('archived' in p) m.archived = !!p.archived;
      return;
    }
    case 'expense.save': {
      const input = expenseInput(g, op.input, strict);
      const built = buildExpense(input, g.currency);
      const i = g.expenses.findIndex((e) => e.id === built.id);
      if (i >= 0) {
        need(g.expenses[i].type === 'expense', 'type');
        const { rateDate, pending, ...old } = g.expenses[i];
        // The table it counts by (rebase.js) stays while its day does, also in the group currency (no rate of its own).
        const keep = !built.rateDate && rateDate && built.currency === g.currency && built.date === old.date ? { rateDate } : {};
        g.expenses[i] = { ...old, ...built, ...keep, deleted: old.deleted, updatedAt: op.at };
        log(g, op, actor, 'edit', built.id);
      } else {
        g.expenses.push({ ...built, createdAt: op.at, createdBy: actor });
        log(g, op, actor, 'add', built.id);
      }
      return;
    }
    case 'payment.add': {
      const e = paymentInput(g, op.input ?? {}, strict);
      g.expenses.push({ ...e, createdAt: op.at, createdBy: actor });
      log(g, op, actor, 'add', e.id);
      return;
    }
    case 'import': {
      // Entries from another app (e.g. a Splitwise CSV), all or none; marked with where they came from.
      const source = text(op.source, 40);
      need(Array.isArray(op.entries) && op.entries.length > 0 && op.entries.length <= 2000, 'entries');
      for (const x of op.entries) {
        let e;
        if (x?.kind === 'expense') {
          const input = expenseInput(g, x.input, strict);
          need(!g.expenses.some((y) => y.id === input.id), 'id');
          e = buildExpense(input, g.currency);
        } else if (x?.kind === 'payment') e = paymentInput(g, x.input ?? {}, strict);
        else fail('entry');
        g.expenses.push({ ...e, createdAt: op.at, createdBy: actor, imported: source });
        log(g, op, actor, 'import', e.id, { source });
      }
      return;
    }
    case 'expense.delete': {
      const e = g.expenses.find((x) => x.id === op.expenseId) ?? fail('expense');
      e.deleted = !!op.deleted;
      log(g, op, actor, op.deleted ? 'delete' : 'restore', e.id);
      return;
    }
    default:
      fail('type');
  }
}

/** Applies a list of ops on a copy; invalid ones are skipped. */
export function applyAll(g, ops, actor) {
  const copy = structuredClone(g);
  for (const op of ops) {
    try {
      const trial = structuredClone(copy);
      apply(trial, op, actor);
      Object.assign(copy, trial);
    } catch (err) {
      if (!(err instanceof OpError)) throw err;
    }
  }
  return copy;
}
