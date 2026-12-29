// Exchange rates of a group over time: every foreign currency against the group's, in % since the first entry; below,
// the real prices of today, or of the day under the finger.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { scrub } from '../ui/scrub.js';
import { store } from '../store.js';
import { currencyName, formatMoney } from '../core/money.js';
import { foreignCurrencies, plan, series, ticks, unitsFor } from '../core/history.js';
import { loadPastRates, pastRates } from '../core/rates.js';
import { notFound } from './group.js';

const COLOURS = 8; // see --s1 … --s8 in app.css; more currencies are only listed
const W = 358;
const H = 220;
const TOP = 28;
const BOTTOM = 22;
const LEFT = 48;
const RIGHT = W - 16;

let picked = null; // the day chosen in the plot (null: today); kept until the page is left

const today = () => new Date().toLocaleDateString('sv-SE');
const time = (d) => Date.parse(`${d}T00:00:00Z`);
const day = (d, opts = { day: 'numeric', month: 'short' }) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', d.slice(0, 4) === today().slice(0, 4) ? opts : { ...opts, year: 'numeric' });
const number = (v, digits) => Math.abs(v).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const percent = (v, digits = 1) => {
  const t = number(v, digits);
  return `${/[1-9]/.test(t) ? (v < 0 ? '−' : '+') : ''}${t}\u00a0%`;
};

function data(g) {
  const { start, dates } = plan(g, today());
  const currencies = foreignCurrencies(g);
  const wanted = [...currencies, g.currency].sort();
  const all = series(pastRates(dates, wanted), currencies, g.currency, start);
  const days = [...new Set(all.flatMap((s) => s.points.map((p) => p.date)))].sort();
  return { g, start, dates, wanted, all, days };
}

/** Where things are in the plot. */
function scale({ all, start, dates }) {
  const lines = all.slice(0, COLOURS).filter((s) => s.points.length);
  const values = lines.flatMap((s) => s.points.map((p) => p.pct));
  // Some air around the lines; hardly any change stays a flat line.
  const [min, max] = [Math.min(-0.5, ...values), Math.max(0.5, ...values)];
  const [lo, hi] = [min - (max - min) * 0.08, max + (max - min) * 0.08];
  const [a, b] = [time(dates[0]), time(dates.at(-1))];
  return {
    lines,
    t: ticks(lo, hi),
    x: (d) => LEFT + ((time(d) - a) / (b - a)) * (RIGHT - LEFT),
    y: (v) => TOP + ((hi - v) / (hi - lo)) * (H - TOP - BOTTOM),
    startX: start && start > dates[0] ? LEFT + ((time(start) - a) / (b - a)) * (RIGHT - LEFT) : null,
  };
}

function plot(d) {
  const { lines, t, x, y, startX } = scale(d);
  const path = (points) => points.map((p) => `${x(p.date).toFixed(1)},${y(p.pct).toFixed(1)}`).join(' ');
  const colour = (s) => `--c:var(--s${d.all.indexOf(s) + 1})`;
  return html`
    <svg class="fx-plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kursverlauf gegenüber ${d.g.currency}, die Werte stehen in der Liste darunter">
      ${startX !== null ? html`<rect class="fx-before" x="${LEFT}" y="${TOP}" width="${startX - LEFT}" height="${H - TOP - BOTTOM}"></rect>` : ''}
      ${t.list.map((v) => html`
        <line class="${Math.abs(v) < 1e-9 ? 'fx-zero' : 'fx-grid'}" x1="${LEFT}" x2="${RIGHT}" y1="${y(v)}" y2="${y(v)}"></line>
        <text class="fx-text" x="${LEFT - 6}" y="${y(v) + 3.5}" text-anchor="end">${percent(v, t.digits)}</text>`)}
      ${startX !== null
        ? html`<line class="fx-start" x1="${startX}" x2="${startX}" y1="${TOP - 6}" y2="${H - BOTTOM}"></line>
            <text class="fx-text" x="${startX > W / 2 ? startX + 4 : startX - 4}" y="${TOP - 12}" text-anchor="${startX > W / 2 ? 'end' : 'start'}">Erste Ausgabe</text>`
        : ''}
      <text class="fx-text" x="${LEFT}" y="${H - 5}">${day(d.dates[0])}</text>
      <text class="fx-text" x="${RIGHT}" y="${H - 5}" text-anchor="end">Heute</text>
      ${lines.map((s) => {
        const before = startX === null ? [] : s.points.filter((p) => p.date <= d.start);
        const since = startX === null ? s.points : s.points.filter((p, i) => p.date >= d.start || (s.points[i + 1]?.date ?? '') > d.start || i === s.points.length - 1);
        return html`
          ${before.length > 1 ? html`<polyline class="fx-line before" points="${path(before)}"></polyline>` : ''}
          <polyline class="fx-line" style="${colour(s)}" points="${path(since)}"></polyline>`;
      })}
      <line class="fx-cross" data-cross y1="${TOP}" y2="${H - BOTTOM}" visibility="hidden"></line>
      ${lines.map((s) => html`<circle class="fx-dot" style="${colour(s)}" data-dot="${s.cur}" r="4" cx="${x(s.points.at(-1).date)}" cy="${y(s.points.at(-1).pct)}"></circle>`)}
    </svg>`;
}

/** The rate of a currency on a day (or the last one before it). */
const at = (s, date) => s.points.filter((p) => p.date <= date).at(-1) ?? s.points[0];

const price = (s, p, to) => {
  const n = unitsFor(s.points.at(-1).rate); // the same number of units for every day
  return `${n.toLocaleString('de-DE')} ${s.cur} = ${formatMoney(Math.round(n * p.rate * 100), to)}`;
};

function content(d, failed) {
  const { g, all, start, days } = d;
  if (!days.length) {
    return html`<div class="empty"><p>${failed ? 'Kurse gerade nicht verfügbar' : 'Kurse werden geladen …'}</p></div>`;
  }
  return html`
    <p class="fx-day"><strong data-day></strong><span class="sub">gegenüber ${day(start ?? days[0])}</span></p>
    <div class="card fx-card" data-plot tabindex="0">${plot(d)}</div>
    <ul class="list card">
      ${all.map((s, i) => html`
        <li class="fx-row">
          <span class="fx-key" style="--c:${i < COLOURS ? `var(--s${i + 1})` : 'transparent'}"></span>
          <span class="row-main"><span class="row-title">${currencyName(s.cur)}</span><span class="sub" data-price="${s.cur}">${s.points.length ? '' : 'Kein Kurs verfügbar'}</span></span>
          <span class="row-end strong" data-pct="${s.cur}"></span>
        </li>`)}
    </ul>`;
}

export default {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    return html`
      <div class="screen fx-page">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}/einstellungen" data-back="/g/${g.id}/einstellungen" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Kurse</h2>
          <span class="icon-btn ghost"></span>
        </header>
        <div class="fx-body">${foreignCurrencies(g).length ? content(data(g)) : html`<div class="empty"><p>Keine Fremdwährungen</p></div>`}</div>
      </div>`;
  },
  mount(root, { params }) {
    const g = store.group(params.id);
    const body = root.querySelector('.fx-body');
    if (!g || !foreignCurrencies(g).length) return;
    const page = location.pathname;
    let gone = false;

    const wire = (d) => {
      const box = body.querySelector('[data-plot]');
      if (!box) return;
      const s = scale(d);
      const last = d.days.length - 1;
      const show = (i) => {
        const index = Math.max(0, Math.min(last, i));
        const date = d.days[index];
        const now = index === last;
        picked = now ? null : date;
        body.querySelector('[data-day]').textContent = now ? 'Heute' : day(date, { weekday: 'short', day: 'numeric', month: 'long' });
        const cross = body.querySelector('[data-cross]');
        cross.setAttribute('visibility', now ? 'hidden' : 'visible');
        cross.setAttribute('x1', s.x(date));
        cross.setAttribute('x2', s.x(date));
        for (const c of d.all) {
          if (!c.points.length) continue;
          const p = at(c, date);
          body.querySelector(`[data-price="${c.cur}"]`).textContent = price(c, p, d.g.currency);
          body.querySelector(`[data-pct="${c.cur}"]`).textContent = percent(p.pct);
          const dot = body.querySelector(`[data-dot="${c.cur}"]`);
          dot?.setAttribute('cx', s.x(p.date));
          dot?.setAttribute('cy', s.y(p.pct));
        }
        return index;
      };
      const i = picked ? d.days.indexOf(picked) : -1;
      scrub(box, {
        start: i < 0 ? last : i,
        nearest: (px) => d.days.reduce((best, date, k) => (Math.abs(s.x(date) - px * W) < Math.abs(s.x(d.days[best]) - px * W) ? k : best), 0),
        show,
      });
    };
    const draw = (failed) => {
      const d = data(g);
      body.innerHTML = content(d, failed);
      wire(d);
    };

    const d = data(g);
    wire(d);
    loadPastRates(d.dates, d.wanted).then(
      (fresh) => !gone && (fresh || !d.days.length) && draw(true),
      () => !gone && !d.days.length && draw(true),
    );
    return () => {
      gone = true;
      if (location.pathname !== page) picked = null; // left (not just drawn again)
    };
  },
};
