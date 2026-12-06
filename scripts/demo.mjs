// Creates a demo group on a running local server, to try the currency model by hand.
//
//   npm run dev            (or npm run dev:remote), then in a second terminal:
//   npm run demo                                   → demo account demo@splittable.test / demo-passwort
//   npm run demo -- --email you@x.de --password …  → into your own local account
//   options: --url http://127.0.0.1:8732  --name Demo
//
// The group "Demo Peru" is booked in EUR, with expenses in EUR and PEN (each at its day's rate):
// Chris has settled everything in EUR and was removed; the others still owe each other in both currencies.
import { uid } from '../public/js/core/expense.js';
import { transfers, balances } from '../public/js/core/balances.js';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const url = (arg('url', process.env.DEMO_URL ?? 'http://127.0.0.1:8732')).replace(/\/$/, '');
const email = arg('email', 'demo@splittable.test');
const password = arg('password', 'demo-passwort');
const name = arg('name', 'Demo');

let cookie = '';
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${url}/api${path}`, {
    method,
    headers: { origin: url, cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${method} ${path}: ${res.status} ${data.error ?? ''}`), { status: res.status });
  return data;
}

const day = (n) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv-SE');
/** EUR per 1 PEN on that day, as the app takes it (6 significant digits). */
async function penToEur(date) {
  const { eur } = await api(`/rates?date=${date}`);
  return Number((1 / eur.PEN).toPrecision(6));
}

try {
  await api('/auth/login', { method: 'POST', body: { email, password } });
} catch (err) {
  if (err.status !== 401) throw err;
  await api('/auth/register', { method: 'POST', body: { name, email, password } });
}
const { user } = await api('/me');

const [me, anna, ben, chris] = [uid(), uid(), uid(), uid()];
const gid = uid();
await api('/groups', {
  method: 'POST',
  body: {
    meId: me,
    group: {
      id: gid, name: 'Demo Peru', emoji: '🦙', color: 'sun', photo: null, currency: 'EUR',
      members: [{ id: me, name: user.name }, { id: anna, name: 'Anna' }, { id: ben, name: 'Ben' }, { id: chris, name: 'Chris' }],
    },
  },
});

const at = () => new Date().toISOString();
const send = async (ops) => (await api(`/groups/${gid}/ops`, { method: 'POST', body: { ops } })).group;
const expense = (title, category, amount, currency, rate, date, paidBy, who) => ({
  id: uid(), at: at(), type: 'expense.save',
  input: { id: uid(), title, category, amount, currency, rate, date, paidBy, split: { mode: 'equal', values: Object.fromEntries(who.map((m) => [m, 1])) } },
});
const payment = (from, to, amount, date, fx = {}) => ({ id: uid(), at: at(), type: 'payment.add', input: { id: uid(), from, to, amount, date, ...fx } });

const all = [me, anna, ben, chris];
let g = await send([
  expense('Hostel Lima', 'stay', 12000, 'EUR', 1, day(6), me, all),
  expense('Ceviche', 'food', 18000, 'PEN', await penToEur(day(5)), day(5), anna, all),
  expense('Bus nach Cusco', 'transport', 24000, 'PEN', await penToEur(day(4)), day(4), ben, all),
]);

// Chris pays everything he owes, in EUR, then is removed (only possible when settled).
g = await send(transfers(g).filter((t) => t.from === chris).map((t) => payment(t.from, t.to, t.amount, day(3))));
if (balances(g)[chris] !== 0) throw new Error('Chris is not settled');
g = await send([{ id: uid(), at: at(), type: 'member.update', memberId: chris, patch: { archived: true } }]);

g = await send([
  expense('Pisco Sour', 'drinks', 9000, 'PEN', await penToEur(day(2)), day(2), me, [me, anna, ben]),
  payment(ben, anna, 5000, day(1), { currency: 'PEN', rate: await penToEur(day(1)) }),
]);

const eur = (c) => `${(c / 100).toFixed(2)} €`;
console.log(`Demo-Gruppe angelegt: ${url}/g/${gid}`);
console.log(`Anmelden mit: ${email} / ${password}`);
console.log('Salden (EUR):', Object.fromEntries(g.members.map((m) => [m.name, eur(balances(g)[m.id])])));
