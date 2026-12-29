// Currency converter (/umrechner): two amounts, each can be typed; below, the rate over time. `?von=PEN&nach=EUR`
// chooses the currencies, else the last ones.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { scrub } from '../ui/scrub.js';
import { pickCurrency } from '../ui/pickers.js';
import { store } from '../store.js';
import { CURRENCIES, currencyName } from '../core/money.js';
import { foreignCurrencies, ticks } from '../core/history.js';
import { formatNumber, parseNumber, unitsOf } from '../core/convert.js';
import { getRate, latestRate, pairRates } from '../core/rates.js';

const RANGES = [['1w', '1 W', '1 Woche'], ['1m', '1 M', '1 Monat'], ['6m', '6 M', '6 Monate'], ['1y', '1 J', '1 Jahr'], ['5y', '5 J', '5 Jahre'], ['10y', '10 J', '10 Jahre']];
const KEY = 'sf-converter';
const W = 358;
const H = 200;
const TOP = 16;
const BOTTOM = 24;
const LEFT = 54;
const RIGHT = W - 16;

// cur: the two currencies; side: the field typed in last, `text` what is in it (the other one follows).
let state = null;

function load(query) {
  let last = {};
  try {
    last = JSON.parse(localStorage.getItem(KEY)) ?? {};
  } catch {
    /* none */
  }
  const ok = (c) => CURRENCIES.includes(c);
  const groups = store.groups();
  const home = groups.map((g) => g.currency).find(ok) ?? 'EUR';
  const other = groups.flatMap(foreignCurrencies).find((c) => ok(c) && c !== home) ?? (home === 'EUR' ? 'USD' : 'EUR');
  const asked = [query.get('von'), query.get('nach')];
  const cur = [asked, last.cur ?? [], [other, home]].find(([a, b]) => ok(a) && ok(b) && a !== b);
  state = { cur: [...cur], side: 0, text: state?.text ?? '100', range: RANGES.some(([r]) => r === last.range) ? last.range : '1y' };
}

const save = () => localStorage.setItem(KEY, JSON.stringify({ cur: state.cur, range: state.range }));

const time = (d) => Date.parse(`${d}T00:00:00Z`);
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });
const percent = (v) => {
  const t = Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${t === '0,0' ? '' : v < 0 ? '−' : '+'}${t}\u00a0%`;
};

function scale(points) {
  const n = unitsOf(points.at(-1)[1]);
  const values = points.map(([, r]) => r * n);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const air = Math.max((max - min) * 0.1, max * 0.001); // a fixed rate stays a flat line
  const [lo, hi] = [min - air, max + air];
  const [a, b] = [time(points[0][0]), time(points.at(-1)[0])];
  return {
    n,
    t: ticks(lo, hi),
    x: (d) => LEFT + ((time(d) - a) / (b - a)) * (RIGHT - LEFT),
    y: (r) => TOP + ((hi - r * n) / (hi - lo)) * (H - TOP - BOTTOM),
  };
}

function plot(points, { t, n, x, y }) {
  const [last] = points.slice(-1);
  return html`
    <svg class="fx-plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kursverlauf ${state.cur[0]} in ${state.cur[1]}">
      ${t.list.map((v) => html`
        <line class="fx-grid" x1="${LEFT}" x2="${RIGHT}" y1="${y(v / n)}" y2="${y(v / n)}"></line>
        <text class="fx-text" x="${LEFT - 6}" y="${y(v / n) + 3.5}" text-anchor="end">${v.toLocaleString('de-DE', { minimumFractionDigits: t.digits, maximumFractionDigits: t.digits })}</text>`)}
      <text class="fx-text" x="${LEFT}" y="${H - 5}">${day(points[0][0])}</text>
      <text class="fx-text" x="${RIGHT}" y="${H - 5}" text-anchor="end">Heute</text>
      <polyline class="fx-line" points="${points.map(([d, r]) => `${x(d).toFixed(1)},${y(r).toFixed(1)}`).join(' ')}"></polyline>
      <line class="fx-cross" data-cross y1="${TOP}" y2="${H - BOTTOM}" visibility="hidden"></line>
      <circle class="fx-dot" data-dot r="4" cx="${x(last[0])}" cy="${y(last[1])}"></circle>
    </svg>`;
}

const field = (i) => html`
  <div class="conv-row">
    <button class="conv-cur" data-cur="${i}"><span class="conv-code">${state.cur[i]}${icon('chevron')}</span><span class="sub">${currencyName(state.cur[i])}</span></button>
    <input class="conv-amount" data-amount="${i}" inputmode="decimal" enterkeyhint="done" autocomplete="off" maxlength="16" placeholder="0" aria-label="Betrag in ${state.cur[i]}">
  </div>`;

export default {
  render({ query }) {
    load(query);
    return html`
      <div class="screen fx-page conv-page">
        <header class="bar">
          <a class="icon-btn" href="/profil" data-back="/profil" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Währungsrechner</h2>
          <span class="icon-btn ghost"></span>
        </header>
        <div class="card conv-card"></div>
        <div class="conv-chart"></div>
        <div class="segmented conv-ranges" role="tablist" aria-label="Zeitraum">
          <span class="segmented-thumb"></span>
          ${RANGES.map(([r, short, name]) => html`<button role="tab" data-range="${r}" aria-label="${name}">${short}</button>`)}
        </div>
      </div>`;
  },
  mount(root) {
    const card = root.querySelector('.conv-card');
    const chart = root.querySelector('.conv-chart');
    const seg = root.querySelector('.conv-ranges');
    let rate = null; // units of cur[1] per 1 cur[0], today
    let turn = 0; // answers to an older choice are dropped

    /** Writes the field that follows. */
    const follow = () => {
      const other = 1 - state.side;
      const v = parseNumber(state.text);
      card.querySelector(`[data-amount="${other}"]`).value = v === null || !rate ? '' : formatNumber(state.side ? v / rate : v * rate, state.cur[other]);
    };
    const drawCard = () => {
      card.innerHTML = html`${field(0)}<button class="conv-swap" data-swap aria-label="Währungen tauschen">${icon('swap')}</button>${field(1)}`;
      card.querySelector(`[data-amount="${state.side}"]`).value = state.text;
      follow();
    };
    const drawChart = (points, failed) => {
      if (!points || points.length < 2) {
        chart.innerHTML = html`<p class="fx-day"><strong>&nbsp;</strong><span class="sub">&nbsp;</span></p><div class="card fx-card conv-wait"><p class="sub">${failed || points ? 'Verlauf gerade nicht verfügbar' : ''}</p></div>`;
        return;
      }
      const s = scale(points);
      chart.innerHTML = html`<p class="fx-day"><strong data-rate></strong><span class="sub" data-day></span></p><div class="card fx-card" data-plot tabindex="0">${plot(points, s)}</div>`;
      const last = points.length - 1;
      scrub(chart.querySelector('[data-plot]'), {
        start: last,
        nearest: (px) => points.reduce((best, [d], i) => (Math.abs(s.x(d) - px * W) < Math.abs(s.x(points[best][0]) - px * W) ? i : best), 0),
        show(want) {
          const i = Math.max(0, Math.min(last, want));
          const [d, r] = points[i];
          const value = (r * s.n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumSignificantDigits: 5 });
          chart.querySelector('[data-rate]').textContent = `${s.n.toLocaleString('de-DE')} ${state.cur[0]} = ${value} ${state.cur[1]}`;
          chart.querySelector('[data-day]').textContent = `${i === last ? 'Heute' : day(d)} · ${percent((r / points[0][1] - 1) * 100)} seit ${day(points[0][0])}`;
          const cross = chart.querySelector('[data-cross]');
          cross.setAttribute('visibility', i === last ? 'hidden' : 'visible');
          cross.setAttribute('x1', s.x(d));
          cross.setAttribute('x2', s.x(d));
          const dot = chart.querySelector('[data-dot]');
          dot.setAttribute('cx', s.x(d));
          dot.setAttribute('cy', s.y(r));
          return i;
        },
      });
    };
    /** Rate and history of the chosen currencies: from what is on hand at once, then from the server. */
    const update = () => {
      const mine = ++turn;
      const [from, to] = state.cur;
      let known = false; // the history's own rate of today counts, so that both parts of the page agree
      seg.style.setProperty('--n', RANGES.length);
      seg.style.setProperty('--i', RANGES.findIndex(([r]) => r === state.range));
      seg.querySelectorAll('[data-range]').forEach((b) => b.setAttribute('aria-selected', b.dataset.range === state.range));
      const use = (r) => {
        if (mine !== turn || !r) return;
        rate = r;
        follow();
      };
      const ready = pairRates(from, to, state.range, (points) => {
        if (mine !== turn) return;
        known = points?.length > 0;
        if (known) use(points.at(-1)[1]);
        drawChart(points, !points);
      });
      if (ready) return;
      rate = latestRate(from, to) ?? rate;
      follow();
      getRate(from, to).then((r) => known || use(r));
      drawChart(null);
    };
    const choose = (cur) => {
      state.cur = cur;
      rate = null;
      save();
      drawCard();
      update();
    };

    drawCard();
    update();

    card.addEventListener('input', (e) => {
      state.side = Number(e.target.dataset.amount);
      state.text = e.target.value;
      follow();
    });
    card.addEventListener('focusin', (e) => e.target.matches('input') && e.target.select());
    card.addEventListener('keydown', (e) => e.key === 'Enter' && e.target.matches('input') && e.target.blur());
    card.addEventListener('click', async (e) => {
      if (e.target.closest('[data-swap]')) return choose([state.cur[1], state.cur[0]]);
      const b = e.target.closest('[data-cur]');
      if (!b) return;
      const i = Number(b.dataset.cur);
      const c = await pickCurrency(state.cur[i], state.cur[i]);
      if (!c || c === state.cur[i] || !root.contains(card)) return;
      if (c === state.cur[1 - i]) return choose([state.cur[1], state.cur[0]]);
      choose(i ? [state.cur[0], c] : [c, state.cur[1]]);
    });
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-range]');
      if (!b || b.dataset.range === state.range) return;
      state.range = b.dataset.range;
      save();
      update();
    });
    return () => turn++;
  },
};
