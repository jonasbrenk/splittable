// Start: totals across groups and the group list.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { groupTile, owed, shortName } from '../ui/bits.js';
import { toast } from '../ui/toast.js';
import { formatMoney } from '../core/money.js';
import { balances, transfers } from '../core/balances.js';
import { store } from '../store.js';
import { countUp } from '../ui/motion.js';
import { illustration } from '../ui/illustrations.js';
import { openSheet } from '../ui/sheet.js';
import { navigate } from '../router.js';

/** "+": a new group, or joining one by its link (in the installed app, links open in Safari instead). */
function addMenu() {
  let to = null;
  openSheet({
    title: 'Gruppe hinzufügen',
    body: html`<ul class="list pick">
      <li><button class="row" data-to="/neu"><span class="av add">${icon('plus')}</span><span class="row-main"><span class="row-title">Neue Gruppe</span><span class="sub">Für eine Reise, die WG, einen Abend</span></span>${icon('chevron', 'row-chevron')}</button></li>
      <li><button class="row" data-to="/beitreten"><span class="av add">${icon('link')}</span><span class="row-main"><span class="row-title">Gruppe beitreten</span><span class="sub">Mit einem Einladungslink</span></span>${icon('chevron', 'row-chevron')}</button></li>
    </ul>`,
    mount(node, close) {
      node.querySelectorAll('[data-to]').forEach((b) =>
        b.addEventListener('click', () => {
          to = b.dataset.to;
          close();
        }),
      );
    },
  }).then(() => to && navigate(to));
}

let query = ''; // kept across live re-renders

const norm = (s) => s.toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const matches = (g) => !query || norm(g.name).includes(norm(query));

function myBalance(g) {
  const me = store.me(g.id);
  return me ? (balances(g)[me] ?? 0) : 0;
}

function totals(groups) {
  const t = {};
  for (const g of groups) {
    t[g.currency] = (t[g.currency] ?? 0) + myBalance(g);
  }
  const pos = Object.entries(t).filter(([, v]) => v > 0);
  const neg = Object.entries(t).filter(([, v]) => v < 0);
  return { pos, neg };
}

function hero(groups) {
  const { pos, neg } = totals(groups);
  const line = (label, list, tone) =>
    list.length
      ? html`<div class="hero-line">
          <span class="hero-label">${label}</span>
          ${list.map(([cur, v]) => html`<span class="hero-amt ${tone}" data-count="${Math.abs(v)}" data-cur="${cur}" data-key="home-${tone}-${cur}">${formatMoney(Math.abs(v), cur)}</span>`)}
        </div>`
      : '';
  if (!pos.length && !neg.length) return html`<div class="hero"><span class="hero-label">Alles ausgeglichen</span></div>`;
  return html`<div class="hero">${line('Du bekommst', pos, 'pos')}${line('Du schuldest', neg, 'neg')}</div>`;
}

/** Invitations by e-mail: "Jonas lädt dich in Gundi Gustavs ein", join or decline right here. */
function invitationCards() {
  const list = store.invitations();
  if (!list.length) return '';
  return html`
    <section class="invites">
      ${list.map(
        (inv) => html`
          <div class="invite-card" data-inv="${inv.id}">
            ${groupTile({ id: inv.groupId, emoji: inv.emoji || '👋', color: inv.color || 'ocean', photo: null })}
            <div class="invite-main">
              <p><b>${inv.fromName}</b> lädt dich in <b>${inv.groupName}</b> ein${inv.memberName ? html` – als <b>${inv.memberName}</b>` : ''}</p>
              <div class="invite-actions">
                <button class="btn ghost small" data-decline>Ablehnen</button>
                <button class="btn primary small" data-accept>Beitreten</button>
              </div>
            </div>
          </div>`,
      )}
    </section>`;
}

function wireInvitations(root) {
  for (const el of root.querySelectorAll('[data-inv]')) {
    const inv = store.invitations().find((x) => x.id === el.dataset.inv);
    if (!inv) continue;
    el.querySelector('[data-accept]').addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        const g = await store.acceptInvitation(inv);
        navigate(`/g/${g.id}`);
      } catch (err) {
        // The place meant for me was taken meanwhile (or the link changed): choose on the invitation page.
        if (err.status) navigate(`/einladung/${inv.token}`);
        else {
          toast('Keine Verbindung', { error: true });
          e.currentTarget.disabled = false;
        }
      }
    });
    el.querySelector('[data-decline]').addEventListener('click', () => store.declineInvitation(inv));
  }
}

// The amount of a debt rolls when it changes (countUp).
const roll = (g, t) => html` data-count="${t.amount}" data-cur="${g.currency}" data-key="card-${g.id}-${t.from}-${t.to}"`;

function card(g) {
  const b = myBalance(g);
  const active = g.members.filter((m) => !m.archived).length;
  // Whom I owe / who owes me, as on the group page (at most three lines).
  const me = store.me(g.id);
  const mine = me ? transfers(g).filter((t) => t.from === me || t.to === me) : [];
  const lines = mine.slice(0, 3).map((t) =>
    t.from === me
      ? html`<li>Du schuldest ${shortName(g, t.to)} <b class="neg"${roll(g, t)}>${formatMoney(t.amount, g.currency)}</b></li>`
      : html`<li>${shortName(g, t.from)} schuldet dir <b class="pos"${roll(g, t)}>${formatMoney(t.amount, g.currency)}</b></li>`,
  );
  if (mine.length > 3) lines.push(html`<li>und ${mine.length - 3} weitere</li>`);
  return html`
    <a class="group-card pressable" href="/g/${g.id}" data-name="${g.name}" ${matches(g) ? '' : 'hidden'}>
      ${groupTile(g)}
      <span class="group-card-main">
        <span class="group-card-name">${g.name}</span>
        <span class="sub">${active === 1 ? '1 Person' : `${active} Personen`}</span>
      </span>
      <span class="group-card-bal row-end">${owed(b, g.currency, true, `card-${g.id}`)}</span>
      ${lines.length ? html`<ul class="group-card-debts">${lines}</ul>` : ''}
    </a>`;
}

export default {
  live: true,
  render() {
    const groups = store.groups();
    return html`
      <div class="screen home tab-root" data-refresh>
        <header class="bar bar-home">
          <h1 class="large-title">Gruppen</h1>
          ${store.online() ? '' : html`<span class="offline-pill">${icon('wifiOff')}Offline</span>`}
          <button class="icon-btn filled" data-add aria-label="Gruppe erstellen oder beitreten">${icon('plus')}</button>
        </header>
        ${invitationCards()}
        ${groups.length
          ? html`
              <label class="search">
                ${icon('search')}
                <input type="search" placeholder="Suchen" value="${query}" enterkeyhint="search" autocomplete="off" aria-label="Gruppen durchsuchen">
                <button type="button" class="search-clear" aria-label="Suche leeren">${icon('close')}</button>
              </label>
              <div class="hero-wrap" ${query ? 'hidden' : ''}>${groups.length > 1 ? hero(groups) : ''}</div>
              <div class="group-list">${groups.map(card)}</div>
              <p class="empty small no-hits" ${groups.some(matches) ? 'hidden' : ''}>Keine Gruppe gefunden</p>`
          : store.invitations().length
          ? html`<a class="link center-link" href="/neu">Oder eigene Gruppe erstellen</a>`
          : html`<div class="empty">
              ${illustration('groups')}
              <p>Noch keine Gruppen</p>
              <a class="btn primary" href="/neu">Gruppe erstellen</a>
              <a class="link" href="/beitreten">Mit Einladungslink beitreten</a>
            </div>`}
      </div>`;
  },
  mount(root) {
    countUp(root);
    root.querySelector('[data-add]').addEventListener('click', addMenu);
    wireInvitations(root);
    // Filters in place (no re-render, so the keyboard stays open).
    const input = root.querySelector('.search input');
    input?.addEventListener('input', () => {
      query = input.value.trim();
      let hits = 0;
      for (const c of root.querySelectorAll('.group-card')) {
        c.hidden = !!query && !norm(c.dataset.name).includes(norm(query));
        if (!c.hidden) hits++;
      }
      root.querySelector('.hero-wrap').hidden = !!query;
      root.querySelector('.no-hits').hidden = hits > 0;
    });
  },
};
