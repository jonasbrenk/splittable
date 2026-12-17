// Activity log: of one group (/g/:id/verlauf) or across all groups (tab "Aktivität"), newest first.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, memberName, dayLabel, owedInline } from '../ui/bits.js';
import { formatMoney } from '../core/money.js';
import { ownEffect } from '../core/balances.js';
import { store } from '../store.js';
import { notFound } from './group.js';
import { illustration } from '../ui/illustrations.js';

const VERB = { add: 'hinzugefügt', edit: 'bearbeitet', delete: 'gelöscht', restore: 'wiederhergestellt' };

/** An import logs every entry under one op id: shown as one line with a count. */
function collapse(entries) {
  const seen = new Map();
  const out = [];
  for (const it of entries) {
    if (it.l.action !== 'import') {
      out.push(it);
      continue;
    }
    const key = `${it.g.id}:${it.l.id}`;
    if (seen.has(key)) seen.get(key).count++;
    else {
      const first = { ...it, count: 1 };
      seen.set(key, first);
      out.push(first);
    }
  }
  return out;
}

/** Log entries `{ g, l }` grouped by day; with `withGroup` each line also names its group. */
function days(entries, withGroup) {
  const sorted = [...entries].sort((a, b) => b.l.at.localeCompare(a.l.at));
  const out = [];
  for (const it of sorted) {
    const day = new Date(it.l.at).toLocaleDateString('sv-SE');
    if (out.at(-1)?.day !== day) out.push({ day, items: [] });
    out.at(-1).items.push(it);
  }
  const line = ({ g, l, count }) => {
    if (l.action === 'import') {
      const me = store.me(g.id);
      return html`
        <li>
          <a class="row log-row" href="/g/${g.id}">
            ${avatar(store.member(g, l.by), 'sm')}
            <span class="row-main">
              <span class="log-text"><b>${memberName(g, l.by, me)}</b> ${l.by === me ? 'hast' : 'hat'} ${count} ${count === 1 ? 'Eintrag' : 'Einträge'} aus ${l.source || 'einer Datei'} importiert</span>
              <span class="sub">${withGroup ? html`${g.name} · ` : ''}${new Date(l.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</span>
            </span>
          </a>
        </li>`;
    }
    if (l.action === 'currency') {
      const me = store.me(g.id);
      return html`
        <li>
          <a class="row log-row" href="/g/${g.id}">
            ${avatar(store.member(g, l.by), 'sm')}
            <span class="row-main">
              <span class="log-text"><b>${memberName(g, l.by, me)}</b> ${l.by === me ? 'hast' : 'hat'} die Gruppenwährung von ${l.from} auf ${l.to} umgestellt</span>
              <span class="sub">${withGroup ? html`${g.name} · ` : ''}${new Date(l.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · jede Ausgabe zum Kurs ihres Tages</span>
            </span>
          </a>
        </li>`;
    }
    const e = store.expense(g, l.expenseId);
    if (!e) return '';
    const me = store.me(g.id);
    const name = (id) => memberName(g, id, me);
    const who = html`<b>${name(l.by)}</b>`;
    const has = l.by === me ? 'hast' : 'hat';
    const what = e.type === 'payment'
      ? html`die Zahlung ${name(e.paidBy)} → ${name(Object.keys(e.shares)[0])} über ${formatMoney(e.amount, e.currency)}`
      : html`„${e.title}“`;
    const fx = me && l.action !== 'delete' && e.type === 'expense' ? ownEffect(e, me) : null;
    const time = new Date(l.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    return html`
      <li>
        <a class="row log-row" href="/g/${g.id}/a/${e.id}">
          ${avatar(store.member(g, l.by), 'sm')}
          <span class="row-main">
            <span class="log-text">${who} ${has} ${what} ${VERB[l.action]}</span>
            <span class="sub">${withGroup ? html`${g.name} · ` : ''}${time}${fx?.involved && fx.net ? html` · ${owedInline(fx.net, e.currency)}` : ''}</span>
          </span>
        </a>
      </li>`;
  };
  return out.map(
    (d) => html`
      <section class="day">
        <h3 class="day-head">${dayLabel(d.day)}</h3>
        <ul class="list card">${d.items.map(line)}</ul>
      </section>`,
  );
}

export default {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    return html`
      <div class="screen">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Verlauf</h2>
          <span class="icon-btn ghost"></span>
        </header>
        ${days(collapse(g.log.map((l) => ({ g, l }))), false)}
      </div>`;
  },
};

/** Tab "Aktivität": the latest changes in all groups. */
export const allActivity = {
  live: true,
  render() {
    const entries = store.groups().flatMap((g) => g.log.map((l) => ({ g, l })));
    const latest = collapse(entries.sort((a, b) => b.l.at.localeCompare(a.l.at))).slice(0, 150);
    return html`
      <div class="screen tab-root" data-refresh>
        <header class="bar bar-home">
          <h1 class="large-title">Aktivität</h1>
        </header>
        ${latest.length
          ? days(latest, true)
          : html`<div class="empty">${illustration('activity')}<p>Noch nichts passiert</p></div>`}
      </div>`;
  },
};
