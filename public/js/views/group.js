// Group screen: header, my balance and the expenses on one page; Salden and Statistik are their own pages.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, catTile, owed, owedLabel, memberName, dayLabel, GROUP_COLORS } from '../ui/bits.js';
import { formatMoney } from '../core/money.js';
import { settleAttrs, wireSettle } from '../ui/settle.js';
import { balances, ownEffect, transfers as groupTransfers, live, stats } from '../core/balances.js';
import { CATEGORIES } from '../core/categories.js';
import { matcher } from '../core/search.js';
import { store } from '../store.js';
import { toast } from '../ui/toast.js';
import { confirmDanger } from '../ui/confirm.js';
import { swipeRows } from '../ui/swipe.js';
import { countUp } from '../ui/motion.js';
import { illustration } from '../ui/illustrations.js';


let statsMine = false;

const SEARCH_FROM = 15; // entries; fewer are seen at a glance
let search = { gid: null, text: '', typing: false }; // kept across live re-renders and while an entry is open
const searchable = (g) => live(g).length >= SEARCH_FROM || (search.gid === g.id && !!search.text);

export const notFound = html`
  <div class="screen">
    <header class="bar"><a class="icon-btn" href="/" data-back="/">${icon('back')}</a></header>
    <div class="empty">${illustration('search')}<p>Gruppe nicht gefunden</p></div>
  </div>`;

/* ---------- header ---------- */

// Colour of a photo's top edge (see mount), remembered per photo so the header has it from the first frame.
const TOP_KEY = 'sf-top-color';
const topColors = (() => {
  try {
    return JSON.parse(localStorage.getItem(TOP_KEY)) || {};
  } catch {
    return {};
  }
})();
const photoKey = (g) => g.photo && `${g.id}:${g.photo.length}:${g.photo.slice(-24)}`;
const topColor = (g) => (g.photo ? topColors[photoKey(g)] : null);
function rememberTopColor(g, c) {
  const k = photoKey(g);
  if (!k || topColors[k] === c) return;
  for (const old of Object.keys(topColors)) if (old.startsWith(`${g.id}:`)) delete topColors[old];
  topColors[k] = c;
  try {
    localStorage.setItem(TOP_KEY, JSON.stringify(topColors));
  } catch {}
}

function header(g, me) {
  const color = GROUP_COLORS[g.color] ?? GROUP_COLORS.slate;
  const active = g.members.filter((m) => !m.archived);
  return html`
    <header class="g-head ${g.photo ? 'has-photo' : ''}" style="--g:${color[0]};--g-dark:${color[1]}">
      <div class="g-cover" aria-hidden="true" style="${topColor(g) ? `--over-top:${topColor(g)}` : ''}">${g.photo ? html`<img src="${g.photo}" alt=""><img class="g-cover-blur" src="${g.photo}" alt="">` : html`<span class="g-emoji">${g.emoji}</span>`}</div>
      <div class="g-title">
        <h1>${g.name}</h1>
        <a class="g-people" href="/g/${g.id}/einstellungen">
          <span class="av-stack">${active.slice(0, 4).map((m) => avatar(m, 'xs'))}</span>
          ${active.length === 1 ? '1 Person' : `${active.length} Personen`}
        </a>
      </div>
    </header>
    <nav class="g-bar ${g.photo ? 'on-photo' : ''}">
      <div class="g-bar-bg" aria-hidden="true">
        <div class="g-head g-head-copy ${g.photo ? 'has-photo' : ''}" style="--g:${color[0]};--g-dark:${color[1]}">
          <div class="g-cover" style="${topColor(g) ? `--over-top:${topColor(g)}` : ''}">${g.photo ? html`<img src="${g.photo}" alt=""><img class="g-cover-blur" src="${g.photo}" alt="">` : html`<span class="g-emoji">${g.emoji}</span>`}</div>
        </div>
      </div>
      <a class="icon-btn glass" href="/" data-back="/" aria-label="Zurück">${icon('back')}</a>
      <span class="compact-title" aria-hidden="true"><span>${g.name}</span></span>
      ${searchable(g) ? html`<button class="icon-btn glass" data-search aria-label="Ausgaben durchsuchen">${icon('search')}</button>` : ''}
      <a class="icon-btn glass" href="/g/${g.id}/einstellungen" aria-label="Einstellungen">${icon('more')}</a>
    </nav>
    ${me ? summary(g, me) : ''}`;
}

/** My balance and, below, whom I owe or who owes me (as in Salden: simplified or direct, per group setting). */
function summary(g, me) {
  const b = balances(g)[me] ?? 0;
  const name = (id) => memberName(g, id, me);
  const mine = groupTransfers(g).filter((t) => t.from === me || t.to === me);
  const label = b > 0 ? 'Du bekommst' : b < 0 ? 'Du schuldest' : 'Du bist ausgeglichen';
  return html`
    <div class="g-summary">
      <div>
        <div class="sub">${label}</div>
        ${b !== 0
          ? html`<div class="g-summary-amt ${b > 0 ? 'pos' : 'neg'}" data-count="${Math.abs(b)}" data-cur="${g.currency}" data-key="g-${g.id}-${g.currency}">${formatMoney(Math.abs(b), g.currency)}</div>`
          : ''}
      </div>
      <a class="g-summary-more" href="/g/${g.id}/salden">${b !== 0 ? 'Ausgleichen' : 'Salden'} ${icon('chevron', 'inline')}</a>
      ${mine.length
        ? html`<ul class="g-summary-list">
            ${mine.map((t) => {
              const amount = html`<b class="${t.from === me ? 'neg' : 'pos'}" data-count="${t.amount}" data-cur="${g.currency}" data-key="g-${g.id}-${t.from}-${t.to}">${formatMoney(t.amount, g.currency)}</b>`;
              return html`<li><button class="g-summary-line" ${settleAttrs(t)}>${t.from === me ? html`Du schuldest ${name(t.to)} ${amount}` : html`${name(t.from)} schuldet dir ${amount}`}${icon('chevron', 'inline')}</button></li>`;
            })}
          </ul>`
        : ''}
    </div>`;
}

/* ---------- Ausgaben ---------- */

function expenseRow(g, e, me, pending = false) {
  const payer = memberName(g, e.paidBy, me);
  let title;
  let sub;
  if (e.type === 'payment') {
    const to = Object.keys(e.shares)[0];
    title = html`${payer} ${icon('arrow', 'inline')} ${memberName(g, to, me)}`;
    sub = 'Zahlung';
  } else {
    title = e.title;
    const paid = formatMoney(e.amount, e.currency);
    sub = e.paidBy === me ? `Du zahltest ${paid}` : `${payer} zahlte ${paid}`;
  }
  // A row speaks one currency: the expense's own. Totals and balances are in the group currency.
  const fx = me ? ownEffect(e, me) : { involved: false, net: 0 };
  let right;
  const to = e.type === 'payment' ? Object.keys(e.shares)[0] : null;
  if (e.type === 'payment' && (e.paidBy === me || to === me))
    right = html`<span class="eff-label">${e.paidBy === me ? 'gezahlt' : 'erhalten'}</span><span class="amt">${formatMoney(e.amount, e.currency)}</span>`;
  else if (!fx.involved) right = html`<span class="sub">nicht beteiligt</span>`;
  else right = owed(fx.net, e.currency);

  return html`
    <li class="swipe" data-id="${e.id}">
      <button class="swipe-action" aria-label="Löschen">${icon('trash')}</button>
      <a class="swipe-content row ${fx.involved ? '' : 'dim'}" href="/g/${g.id}/a/${e.id}">
        ${catTile(e.type === 'payment' ? null : e.category)}
        <span class="row-main">
          <span class="row-title">${title}</span>
          <span class="sub">${sub}${pending ? html` · <span class="pending">vorgemerkt</span>` : ''}</span>
        </span>
        <span class="row-end">${right}</span>
      </a>
    </li>`;
}

function expensesList(g, me) {
  const list = live(g).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  if (!list.length) {
    return html`<div class="empty">${illustration('receipt')}<p>Noch keine Ausgaben</p></div>`;
  }
  const pending = store.pendingIds(g.id);
  const days = [];
  for (const e of list) {
    if (days.at(-1)?.date !== e.date) days.push({ date: e.date, items: [] });
    days.at(-1).items.push(e);
  }
  const { text, typing } = search.gid === g.id ? search : {};
  const field = !searchable(g) ? '' : html`
    <label class="search" ${text || typing ? '' : 'hidden'}>
      ${icon('search')}
      <input type="search" placeholder="Suchen" value="${text ?? ''}" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Nach Titel, Person, Kategorie oder Betrag suchen">
      <button type="button" class="search-clear" aria-label="Suche leeren">${icon('close')}</button>
    </label>`;
  return html`${field}${days.map(
    (d) => html`
      <section class="day">
        <h3 class="day-head">${dayLabel(d.date)}</h3>
        <ul class="list card">${d.items.map((e) => expenseRow(g, e, me, pending.has(e.id)))}</ul>
      </section>`,
  )}<p class="empty small no-hits" hidden>Nichts gefunden</p>`;
}

/**
 * The search field above the entries, opened by the magnifier in the bar and gone again when left empty. Hides what does
 * not fit, in place (so the keyboard stays open).
 */
function wireSearch(root, g) {
  const input = root.querySelector('.g-body .search input');
  if (!input) return () => {};
  if (search.gid !== g.id) search = { gid: g.id, text: '', typing: false };
  const me = store.me(g.id);
  const names = Object.fromEntries(g.members.map((m) => [m.id, m.id === me ? `Du ${m.name}` : m.name]));
  const entries = new Map(g.expenses.map((e) => [e.id, e]));

  const field = input.closest('.search');
  let ended = false;

  const filter = () => {
    const fits = matcher(search.text, (id) => names[id] ?? '');
    let hits = 0;
    for (const day of root.querySelectorAll('.g-body .day')) {
      let shown = 0;
      for (const row of day.querySelectorAll('[data-id]')) {
        row.hidden = !fits(entries.get(row.dataset.id));
        if (!row.hidden) shown++;
      }
      day.hidden = !shown;
      hits += shown;
    }
    root.querySelector('.no-hits').hidden = hits > 0;
    root.querySelector('.g-body').classList.toggle('searching', !!search.text || search.typing);
  };
  // While searching the field sits right below the bar, so the hits have the whole screen.
  const lift = () => {
    const top = field.getBoundingClientRect().top - root.querySelector('.g-bar').getBoundingClientRect().bottom - 10;
    if (Math.abs(top) > 1) scrollBy({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  if (search.typing) {
    input.focus({ preventScroll: true }); // drawn again while typing
    input.setSelectionRange(input.value.length, input.value.length);
  }
  filter();
  root.querySelector('[data-search]').addEventListener('click', () => {
    field.hidden = false;
    input.focus({ preventScroll: true }); // in the tap: iOS opens the keyboard only then
    lift();
  });
  input.addEventListener('focus', () => {
    search.typing = true;
    filter();
    lift();
  });
  input.addEventListener('blur', () => {
    if (ended) return; // drawn again: goes on in the new field
    search.typing = false;
    filter();
    // Not at once: the list moving up would take the entry away from under a tap.
    setTimeout(() => {
      if (!ended && !search.typing) field.hidden = !search.text;
    }, 300);
  });
  input.addEventListener('input', () => {
    search.text = input.value.trim();
    filter();
  });
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  return () => {
    ended = true;
    if (!location.pathname.startsWith(`/g/${g.id}`)) search = { gid: null, text: '', typing: false };
    else if (location.pathname !== `/g/${g.id}`) search.typing = false;
  };
}

/* ---------- Salden ---------- */

function balancesContent(g, me) {
  const bal = balances(g);
  const transfers = groupTransfers(g).sort((a, b) => (b.from === me || b.to === me) - (a.from === me || a.to === me));
  const people = g.members.filter((m) => !m.archived || bal[m.id] !== 0);
  const max = Math.max(1, ...Object.values(bal).map(Math.abs));
  const name = (id) => memberName(g, id, me);

  return html`
    ${transfers.length
      ? html`
        <h3 class="section-head">Ausgleichen</h3>
        <ul class="list card">
          ${transfers.map(
            (t) => {
              const mine = t.from === me || t.to === me;
              const inner = html`
                <span class="av-stack">${avatar(store.member(g, t.from), 'sm')}${avatar(store.member(g, t.to), 'sm')}</span>
                <span class="row-main">
                  <span class="row-title">${name(t.from)} ${icon('arrow', 'inline muted')} ${name(t.to)}</span>
                </span>
                <span class="row-end strong">${formatMoney(t.amount, g.currency)}</span>
                ${icon('chevron', 'row-chevron')}`;
              return html`<li><button class="row transfer ${mine ? 'mine' : ''}" ${settleAttrs(t)}>${inner}</button></li>`;
            },
          )}
        </ul>`
      : html`<div class="empty small">${illustration('settled')}<p>Alles ausgeglichen</p></div>`}

    <h3 class="section-head">Salden</h3>
    <ul class="list card bars">
      ${[...people].sort((a, b) => bal[b.id] - bal[a.id]).map((m) => {
        const v = bal[m.id];
        const tone = v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero';
        // Half the track each way from the middle; a sliver stays visible for tiny amounts.
        const w = v ? Math.max(3, (Math.abs(v) / max) * 50) : 0;
        return html`
          <li class="bar-row t-${tone} ${m.id === me ? 'me' : ''}">
            ${avatar(m, 'sm')}
            <span class="bar-name">${memberName(g, m.id, me)}</span>
            <span class="bar-amt">${v ? html`<span class="bar-label">${owedLabel(v, m.id === me)}</span> ${formatMoney(Math.abs(v), g.currency)}` : html`<span class="bar-label">ausgeglichen</span>`}</span>
            <span class="bar-track"><span class="bar-fill" style="--w:${w}%"></span></span>
          </li>`;
      })}
    </ul>`;
}

/* ---------- Statistik ---------- */

function statsContent(g, me) {
  const mine = statsMine && me;
  const s = stats(g, mine ? me : null);
  const cur = g.currency;
  const cats = CATEGORIES.map((c) => [c, s.byCategory[c.id] ?? 0]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(1, ...cats.map(([, v]) => v));
  const days = Object.entries(s.byDay).sort(([a], [b]) => a.localeCompare(b));
  const maxDay = Math.max(1, ...days.map(([, v]) => v));
  const people = g.members.filter((m) => s.paid[m.id] || s.consumed[m.id]);
  const maxP = Math.max(1, ...people.flatMap((m) => [s.paid[m.id] ?? 0, s.consumed[m.id] ?? 0]));
  const count = live(g).filter((e) => e.type === 'expense' && (!mine || e.shares[me])).length;

  return html`
    ${me
      ? html`<div class="segmented small stats-toggle" style="--i:${mine ? 1 : 0}">
          <span class="segmented-thumb" style="view-transition-name:seg-thumb-2"></span>
          <button aria-selected="${!mine}" data-mine="0">Gruppe</button>
          <button aria-selected="${!!mine}" data-mine="1">Ich</button>
        </div>`
      : ''}
    <div class="stat-total">
      <div class="sub">${mine ? 'Dein Anteil' : 'Gesamtausgaben'}</div>
      <div class="stat-total-amt">${formatMoney(s.total, cur)}</div>
      <div class="sub">${count} Ausgaben</div>
    </div>

    ${cats.length
      ? html`
        <h3 class="section-head">Kategorien</h3>
        <ul class="list card">
          ${cats.map(
            ([c, v]) => html`
              <li class="cat-row">
                ${catTile(c.id, 'sm')}
                <span class="cat-row-main">
                  <span class="cat-row-top"><span>${c.name}</span><span class="strong">${formatMoney(v, cur)}</span></span>
                  <span class="meter"><span class="meter-fill cat-${c.id}-fill" style="--w:${(v / maxCat) * 100}%"></span></span>
                </span>
                <span class="sub pct">${Math.round((v / s.total) * 100)}&nbsp;%</span>
              </li>`,
          )}
        </ul>`
      : ''}

    ${days.length > 1
      ? html`
        <h3 class="section-head">Pro Tag</h3>
        <div class="card cols">
          ${days.map(([d, v]) => {
            const dt = new Date(`${d}T12:00:00`);
            return html`
              <div class="col" title="${formatMoney(v, cur)}">
                <span class="col-val">${Math.round(v / 100)}</span>
                <span class="col-bar" style="--h:${(v / maxDay) * 100}%"></span>
                <span class="col-label">${dt.getDate()}.${dt.getMonth() + 1}.</span>
              </div>`;
          })}
        </div>`
      : ''}

    ${!mine && people.length
      ? html`
        <h3 class="section-head">Bezahlt und Anteil</h3>
        <ul class="list card">
          ${people.map(
            (m) => html`
              <li class="pp-row">
                ${avatar(m, 'sm')}
                <span class="pp-main">
                  <span class="pp-name">${memberName(g, m.id, me)}</span>
                  <span class="pp-bars">
                    <span class="meter thin"><span class="meter-fill accent" style="--w:${((s.paid[m.id] ?? 0) / maxP) * 100}%"></span></span>
                    <span class="meter thin"><span class="meter-fill muted" style="--w:${((s.consumed[m.id] ?? 0) / maxP) * 100}%"></span></span>
                  </span>
                </span>
                <span class="pp-vals">
                  <span>${formatMoney(s.paid[m.id] ?? 0, cur)}</span>
                  <span class="sub">${formatMoney(s.consumed[m.id] ?? 0, cur)}</span>
                </span>
              </li>`,
          )}
        </ul>
        <div class="legend"><span><i class="dot accent"></i>bezahlt</span><span><i class="dot muted"></i>Anteil</span></div>`
      : ''}`;
}

/* ---------- view ---------- */

const theme = ({ params }) => {
  const g = store.group(params.id);
  return g ? (GROUP_COLORS[g.color] ?? GROUP_COLORS.slate)[matchMedia('(prefers-color-scheme: dark)').matches ? 1 : 0] : null;
};

/** One page: header, my balance (→ Salden page), the expenses. No tabs. */
export const groupView = {
  live: true,
  theme,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    const me = store.me(g.id);
    return html`
      <div class="screen group" data-refresh>
        ${header(g, me)}
        <div class="g-body">${expensesList(g, me)}</div>
      </div>`;
  },
  mount(root, { params }) {
    const g = store.group(params.id);
    if (!g) return;
    countUp(root);
    wireSettle(root, g.id);
    const endSearch = wireSearch(root, g);

    // Briefly highlight a just-saved row, and what others just added.
    const flash = sessionStorage.getItem('sf-flash');
    sessionStorage.removeItem('sf-flash');
    for (const id of [flash, ...store.takeFresh(g.id)]) if (id) root.querySelector(`.swipe[data-id="${id}"]`)?.classList.add('flash');

    // Everything scrolls normally under the bar; the bar's background is the top of the header image.
    const bar = root.querySelector('.g-bar');
    const head = root.querySelector('header.g-head');

    const title = root.querySelector('.g-title');
    const clamp = (v) => Math.min(1, Math.max(0, v));

    // The name flies from its large place into the bar. The large title itself scrolls with the page as usual and,
    // over the last FLY px before it reaches the bar, shrinks and slides to the centre. Done by a CSS scroll-driven
    // animation (in step with the scrolling, no JS lag); at the end the bar's own title takes over in the same
    // spot. Only for names on one line that also fit in the bar; otherwise the large title fades as before.
    const FLY = 60;
    const h1 = title.querySelector('h1');
    const small = root.querySelector('.compact-title > span');
    const canFly = CSS.supports?.('animation-timeline: scroll()');
    const measure = () => {
      root.classList.remove('fly');
      root.classList.toggle('sync', !!canFly); // bar background also fades in step with the scrolling
      root.style.setProperty('--head-h', `${head.offsetHeight}px`);
      if (!canFly) return;
      const l = h1.getBoundingClientRect();
      const t = small.getBoundingClientRect();
      const lineH = parseFloat(getComputedStyle(h1).lineHeight) || parseFloat(getComputedStyle(h1).fontSize) * 1.1;
      const oneLine = l.height < lineH * 1.5;
      const fits = small.scrollWidth <= small.clientWidth + 1;
      if (!oneLine || !fits) return;
      // Scroll offset at which the large title's top reaches the small title's top.
      const end = Math.max(1, l.top + scrollY - t.top);
      root.style.setProperty('--fly-a', `${Math.max(0, end - FLY)}px`);
      root.style.setProperty('--fly-b', `${end}px`);
      root.style.setProperty('--fly-x', `${t.left - l.left}px`);
      root.style.setProperty('--fly-s', String(t.height / l.height));
      root.classList.add('fly');
    };
    let frame = 0;
    // iOS's bounce at the top shows the root background in the gap: on this page, in the upper half, that is the
    // colour of the header's top edge (sampled from the photo, or the group colour), so the gap continues it.
    const docEl = document.documentElement;
    const topImg = head.querySelector('.g-cover img');
    const setTop = (c) => {
      docEl.style.setProperty('--over-top', c);
      root.querySelectorAll('.g-cover').forEach((el) => el.style.setProperty('--over-top', c));
    };
    if (topImg && topColor(g)) setTop(topColor(g)); // known from before: right away
    if (topImg) {
      const sample = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 8;
          c.height = 1;
          const x = c.getContext('2d', { willReadFrequently: true });
          x.drawImage(topImg, 0, 0, topImg.naturalWidth, Math.max(1, topImg.naturalHeight * 0.06), 0, 0, 8, 1);
          const d = x.getImageData(0, 0, 8, 1).data;
          const avg = [0, 1, 2].map((k) => {
            let sum = 0;
            for (let i = k; i < d.length; i += 4) sum += d[i];
            return Math.round((sum / 8) * 0.65); // under the header's 35 % dark shade at the top
          });
          setTop(`rgb(${avg.join(',')})`);
          rememberTopColor(g, `rgb(${avg.join(',')})`);
        } catch {
          setTop('#000');
        }
      };
      if (topImg.complete && topImg.naturalWidth) sample();
      else topImg.addEventListener('load', sample, { once: true });
    } else {
      setTop(`color-mix(in srgb, ${getComputedStyle(head).getPropertyValue('--gc').trim()} 34%, var(--bg))`);
    }
    const people = head.querySelector('.g-people');
    const topSide = () => docEl.classList.toggle('g-top', scrollY < (docEl.scrollHeight - innerHeight) / 2);
    topSide();
    const onScroll = () => {
      if (document.documentElement.classList.contains('page-locked')) return; // page frozen behind a sheet
      topSide();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const barH = bar.getBoundingClientRect().bottom; // bar starts below the notch
        // The large title (name, members …) fades out over 36px before it reaches the bar's buttons.
        const t = clamp((scrollY - (title.offsetTop - barH - 36)) / 36);
        root.style.setProperty('--t', t.toFixed(3));
        // The people chip sits lower: it fades on its own, only once it reaches the bar.
        if (people) {
          const top = people.getBoundingClientRect().top;
          root.style.setProperty('--tp', clamp((barH + 24 - top) / 24).toFixed(3));
        }
        // Transparent while the header is visible; once it is completely under the bar, the bar shows the
        // header's last strip exactly as it was, so nothing changes colour, plus the name (--q).
        const q = scrollY >= head.offsetHeight - barH - 1 ? 1 : 0;
        root.style.setProperty('--q', q);
        root.style.setProperty('--head-h', `${head.offsetHeight}px`);
        bar.classList.toggle('scrolled', q === 1);
      });
    };
    const remeasure = () => {
      measure();
      onScroll();
    };
    measure();
    onScroll();
    document.fonts?.ready.then(remeasure);
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', remeasure);

    const unswipe = swipeRows(root.querySelector('.g-body'), async (id, row) => {
      const e = store.expense(g, id);
      const what = e?.type === 'payment' ? 'Zahlung' : `„${e?.title ?? ''}“`;
      const ok = await confirmDanger({ title: `${what} löschen?` });
      if (!ok) {
        row.querySelector('.swipe-content').style.transform = ''; // slide the row back closed
        return;
      }
      row.classList.add('removing');
      setTimeout(() => {
        store.setDeleted(g.id, id, true);
        toast('Gelöscht', { icon: 'trash', action: 'Rückgängig', onAction: () => store.setDeleted(g.id, id, false) });
      }, 220);
    });
    return () => {
      unswipe();
      endSearch();
      docEl.classList.remove('g-top');
      docEl.style.removeProperty('--over-top');
      removeEventListener('scroll', onScroll);
      removeEventListener('resize', remeasure);
      cancelAnimationFrame(frame);
    };
  },
};

/** Salden: who pays whom, and everyone's balance. Its own page (from the balance card). */
export const balancesView = {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    return html`
      <div class="screen balances-page">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Salden</h2>
          <span class="icon-btn ghost"></span>
        </header>
        ${balancesContent(g, store.me(g.id))}
      </div>`;
  },
  mount(root, { params }) {
    wireSettle(root, params.id);
  },
};

/** Statistik: its own page (from the group's "…" menu). */
export const statsView = {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    return html`
      <div class="screen stats-page">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Statistik</h2>
          <span class="icon-btn ghost"></span>
        </header>
        <div class="stats-body">${statsContent(g, store.me(g.id))}</div>
      </div>`;
  },
  mount(root, { params }) {
    const wire = () =>
      root.querySelectorAll('[data-mine]').forEach((b) =>
        b.addEventListener('click', () => {
          statsMine = b.dataset.mine === '1';
          const g = store.group(params.id);
          if (!g) return;
          root.querySelector('.stats-body').innerHTML = statsContent(g, store.me(g.id));
          wire();
        }),
      );
    wire();
  },
};
