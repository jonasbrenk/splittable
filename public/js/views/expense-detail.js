// One expense or payment: amounts, split, history.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, catTile, memberName, dayLabel, timeLabel, owedInline } from '../ui/bits.js';
import { formatMoney } from '../core/money.js';
import { category } from '../core/categories.js';
import { ownEffect, originalShares } from '../core/balances.js';
import { store } from '../store.js';
import { unsynced } from '../ui/offline.js';
import { back } from '../router.js';
import { toast } from '../ui/toast.js';
import { confirmDanger } from '../ui/confirm.js';
import { openPhoto } from '../ui/viewer.js';
import { notFound } from './group.js';

const ACTION = { add: 'Hinzugefügt', edit: 'Bearbeitet', delete: 'Gelöscht', restore: 'Wiederhergestellt' };
const logTitle = (l, name) => (l.action === 'import' ? `Aus ${l.source || 'einer Datei'} importiert` : `${ACTION[l.action]} von ${name(l.by)}`);

export default {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    const e = g && store.expense(g, params.eid);
    if (!e) return notFound;
    const me = store.me(g.id);
    const name = (id) => memberName(g, id, me);
    const isPay = e.type === 'payment';
    const to = isPay ? Object.keys(e.shares)[0] : null;
    const fx = me ? ownEffect(e, me) : null;
    const cur = e.currency;
    const waiting = store.waiting(g.id).has(e.id);
    const history = g.log.filter((l) => l.expenseId === e.id).reverse();

    return html`
      <div class="screen detail">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <span class="spacer"></span>
          ${!isPay && !e.deleted ? html`<a class="icon-btn" href="/g/${g.id}/a/${e.id}/edit" aria-label="Bearbeiten">${icon('pencil')}</a>` : ''}
        </header>

        <div class="detail-hero">
          ${catTile(isPay ? null : e.category, 'xl')}
          <h1>${isPay ? html`${name(e.paidBy)} ${icon('arrow', 'inline')} ${name(to)}` : e.title}</h1>
          <div class="detail-amt">${formatMoney(e.amount, e.currency)}</div>
          ${e.pending && !waiting
            ? html`<div class="sub">Vorgemerkt</div>`
            : e.pending
            ? ''
            : e.currency !== g.currency
            ? html`<div class="sub">≈ ${formatMoney(e.base, g.currency)}</div>`
            : e.base !== e.amount // a settlement kept exact when the group currency was changed (rebase.js)
              ? html`<div class="sub">zählt als ${formatMoney(e.base, g.currency)}</div>`
              : ''}
          <div class="sub">${dayLabel(e.date)}${isPay ? ' · Zahlung' : ` · ${category(e.category).name}`}</div>
          ${fx?.involved && fx.net !== 0
            ? html`<div class="detail-effect">${owedInline(fx.net, cur)}</div>`
            : ''}
          ${e.deleted ? html`<div class="pill warn">Gelöscht</div>` : ''}
          ${unsynced(e.id, waiting, (cls, style = '') => html`<div class="pill waiting ${cls}" style="${style}">${icon('wifiOff')}<span>Noch nicht synchronisiert</span></div>`) ?? ''}
        </div>

        ${e.note || e.photo
          ? html`<div class="card detail-extra">
              ${e.photo ? html`<button class="thumb lg" data-photo-view><img src="${e.photo}" alt="Beleg"></button>` : ''}
              ${e.note ? html`<p class="detail-note">${e.note}</p>` : ''}
            </div>`
          : ''}

        ${isPay
          ? ''
          : html`
            <ul class="list card">
              <li class="row">
                ${avatar(store.member(g, e.paidBy))}
                <span class="row-main"><span class="row-title">${name(e.paidBy)}</span><span class="sub">bezahlt</span></span>
                <span class="row-end strong">${formatMoney(e.amount, cur)}</span>
              </li>
            </ul>
            <h3 class="section-head">Aufteilung</h3>
            <ul class="list card">
              ${Object.entries(originalShares(e)).map(
                ([id, c]) => html`
                  <li class="row ${id === me ? 'me' : ''}">
                    ${avatar(store.member(g, id), 'sm')}
                    <span class="row-main row-title">${name(id)}</span>
                    <span class="row-end">${formatMoney(c, cur)}</span>
                  </li>`,
              )}
            </ul>`}

        <h3 class="section-head">Verlauf</h3>
        <ul class="list card history">
          ${history.map(
            (l) => html`
              <li class="row">
                <span class="row-main">
                  <span class="row-title">${logTitle(l, name)}</span>
                  <span class="sub">${timeLabel(l.at)}</span>
                </span>
              </li>`,
          )}
        </ul>

        ${e.deleted
          ? html`<button class="btn block tonal" data-restore>Wiederherstellen</button>`
          : html`<button class="btn block danger" data-delete>${icon('trash')} Löschen</button>`}
      </div>`;
  },

  mount(root, { params }) {
    const g = store.group(params.id);
    root.querySelector('[data-delete]')?.addEventListener('click', async () => {
      const e = store.expense(g, params.eid);
      const what = e.type === 'payment' ? 'Zahlung' : `„${e.title}“`;
      if (!(await confirmDanger({ title: `${what} löschen?` }))) return;
      store.setDeleted(g.id, params.eid, true);
      back(`/g/${g.id}`);
      toast('Gelöscht', { icon: 'trash', action: 'Rückgängig', onAction: () => store.setDeleted(g.id, params.eid, false) });
    });
    root.querySelector('[data-photo-view]')?.addEventListener('click', () => openPhoto(store.expense(g, params.eid).photo));
    root.querySelector('[data-restore]')?.addEventListener('click', () => store.setDeleted(g.id, params.eid, false));
  },
};
