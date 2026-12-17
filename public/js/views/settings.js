// Group settings: look, currency, members, sharing.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile, owed, GROUP_COLORS } from '../ui/bits.js';
import { balances } from '../core/balances.js';
import { store } from '../store.js';
import { openSheet } from '../ui/sheet.js';
import { confirmDanger } from '../ui/confirm.js';
import { pickEmoji, pickCurrency, promptText } from '../ui/pickers.js';
import { pickPhoto } from '../ui/photo.js';
import { toast } from '../ui/toast.js';
import { shown } from '../ui/shown.js';
import { notFound } from './group.js';
import { navigate } from '../router.js';
import { groupCsv } from '../core/csv.js';
import { rebase, ratesNeeded } from '../core/rebase.js';
import { ratesFor } from '../core/rates.js';
import { formatMoney } from '../core/money.js';
import { el } from '../ui/html.js';

export function swatches(selected) {
  return html`<div class="swatches" role="radiogroup" aria-label="Farbe">
    ${Object.entries(GROUP_COLORS).map(
      ([k, [c, dark]]) => html`<button class="swatch ${k === selected ? 'on' : ''}" style="--c:${c};--c-dark:${dark}" data-color="${k}" role="radio" aria-checked="${k === selected}" aria-label="${k}"></button>`,
    )}
  </div>`;
}

function memberSheet(g, m) {
  const me = store.me(g.id);
  const bal = balances(g)[m.id] ?? 0;
  return openSheet({
    title: m.name,
    body: html`
      <ul class="list card">
        <li><button class="row" data-act="rename">${icon('pencil')}<span class="row-main row-title">Umbenennen</span></button></li>
        ${m.archived
          ? html`<li><button class="row" data-act="restore">${icon('userPlus')}<span class="row-main row-title">Wiederherstellen</span></button></li>`
          : html`<li><button class="row danger-text" data-act="archive" ${bal !== 0 || m.id === me ? 'disabled' : ''}>
              ${icon('trash')}<span class="row-main"><span class="row-title">Entfernen</span>${bal !== 0 ? html`<span class="sub">Erst ausgleichen</span>` : ''}</span>
            </button></li>`}
      </ul>`,
    mount(node, close) {
      node.querySelectorAll('[data-act]').forEach((b) =>
        b.addEventListener('click', async () => {
          const act = b.dataset.act;
          close();
          if (act === 'rename') {
            const name = await promptText({ title: 'Name', value: m.name });
            if (name) store.updateMember(g.id, m.id, { name });
          }
          if (act === 'archive') store.updateMember(g.id, m.id, { archived: true });
          if (act === 'restore') store.updateMember(g.id, m.id, { archived: false });
        }),
      );
    },
  });
}

/**
 * Changing the currency of a group with entries: shows every balance before and after (computed here with the same
 * code and rates the server uses), then changes it for everyone.
 */
function currencySheet(g, to) {
  const me = store.me(g.id);
  const signed = (c, cur) => (c === 0 ? 'ausgeglichen' : `${c > 0 ? '+' : '−'}${formatMoney(Math.abs(c), cur)}`);
  return openSheet({
    title: `Gruppenwährung ${to}`,
    cancel: true,
    body: html`
      <p class="sheet-text">Jede Ausgabe wird zum Kurs ihres eigenen Tages umgerechnet, als wäre die Gruppe von Anfang an in ${to} gewesen. Danach bleiben die Beträge fest. Was beglichen ist, bleibt beglichen.</p>
      <div data-preview><div class="spinner"></div></div>`,
    async mount(node, close) {
      const box = node.querySelector('[data-preview]');
      const rates = await ratesFor(ratesNeeded(g, to), to);
      if (!rates) {
        box.replaceWith(el(html`<p class="sheet-text bad-text">Kurse gerade nicht verfügbar. Mit Internet nochmal versuchen.</p>`));
        return;
      }
      const before = balances(g);
      const after = balances({ ...g, expenses: rebase(g, to, rates) });
      const people = g.members.filter((m) => !m.archived || before[m.id] || after[m.id]);
      box.replaceWith(el(html`<div>
        <ul class="list card">
          ${people.map((m) => html`<li class="row">
            ${avatar(m, 'sm')}
            <span class="row-main"><span class="row-title">${m.name}${m.id === me ? html` <span class="tag">Du</span>` : ''}</span><span class="sub">vorher ${signed(before[m.id] ?? 0, g.currency)}</span></span>
            <span class="row-end">${owed(after[m.id] ?? 0, to, m.id === me)}</span>
          </li>`)}
        </ul>
        <p class="sheet-text fx-hint">Gilt für alle in der Gruppe und erscheint im Verlauf.</p>
        <div class="confirm-actions"><button class="btn primary" data-ok>Auf ${to} umstellen</button></div>
      </div>`));
      node.querySelector('[data-ok]').addEventListener('click', () => {
        if (store.group(g.id)?.currency !== g.currency) return close(); // changed meanwhile
        store.changeCurrency(g.id, to, rates);
        close();
        toast(`Gruppenwährung jetzt ${to}`);
      });
    },
  });
}

/** Resolves true when the deletion is confirmed. */
function confirmDelete(g) {
  const open = Object.values(balances(g)).some((v) => v !== 0);
  return confirmDanger({
    title: `„${g.name}“ löschen?`,
    text: html`Für alle Mitglieder, endgültig.${open ? html` <b>Es sind noch Schulden offen.</b>` : ''}`,
    ok: 'Endgültig löschen',
  });
}

export default {
  live: true,
  render({ params }) {
    const g = store.group(params.id);
    if (!g) return notFound;
    const me = store.me(g.id);
    const bal = balances(g);
    const sh = shown(g);
    const members = [...g.members].sort((a, b) => a.archived - b.archived);
    const display = g.displayCurrency || g.currency;
    const payIn = g.payCurrency || g.currency;

    return html`
      <div class="screen settings">
        <header class="bar">
          <a class="icon-btn" href="/g/${g.id}" data-back="/g/${g.id}" aria-label="Zurück">${icon('back')}</a>
          <h2 class="bar-title">Gruppe</h2>
          <span class="icon-btn ghost"></span>
        </header>

        <div class="look">
          <button class="look-tile" data-photo aria-label="Foto">
            ${groupTile(g, 'xl')}
            <span class="look-cam">${icon('camera')}</span>
          </button>
          ${g.photo ? html`<button class="link" data-photo-remove>Foto entfernen</button>` : ''}
        </div>

        <ul class="list card">
          <li class="row"><input class="field-plain" data-name value="${g.name}" aria-label="Name" enterkeyhint="done"></li>
          ${g.photo
            ? '' // with a photo, symbol and colour are not shown anywhere
            : html`<li><button class="row" data-emoji><span class="row-main row-title">Symbol</span><span class="row-end big-emoji">${g.emoji}</span>${icon('chevron', 'row-chevron')}</button></li>
              <li class="row col">${swatches(g.color)}</li>`}
          <li>
            <label class="row">
              <span class="row-main"><span class="row-title">Schulden vereinfachen</span><span class="sub">Weniger Überweisungen</span></span>
              <input type="checkbox" class="switch" data-simplify ${g.simplify === false ? '' : 'checked'}>
            </label>
          </li>
        </ul>

        <h3 class="section-head">Währung</h3>
        <ul class="list card">
          <li>
            <button class="row" data-currency>
              <span class="row-main"><span class="row-title">Gruppenwährung</span><span class="sub">Alles wird darin verrechnet</span></span><span class="row-end sub">${g.currency}</span>${icon('chevron', 'row-chevron')}
            </button>
          </li>
          <li>
            <button class="row" data-display>
              <span class="row-main"><span class="row-title">Salden anzeigen in</span><span class="sub">${display === g.currency ? 'Wie Gruppenwährung' : 'Zum heutigen Kurs umgerechnet'}</span></span><span class="row-end sub">${display}</span>${icon('chevron', 'row-chevron')}
            </button>
          </li>
          <li>
            <button class="row" data-pay-currency>
              <span class="row-main"><span class="row-title">Zahlungen in</span><span class="sub">Vorauswahl für Zahlungen</span></span><span class="row-end sub">${payIn}</span>${icon('chevron', 'row-chevron')}
            </button>
          </li>
        </ul>

        <h3 class="section-head">Personen</h3>
        <ul class="list card">
          ${members.map(
            (m) => html`
              <li>
                <button class="row ${m.archived ? 'dim' : ''}" data-member="${m.id}">
                  ${avatar(m, 'sm')}
                  <span class="row-main"><span class="row-title">${m.name}${m.id === me ? html` <span class="tag">Du</span>` : ''}</span></span>
                  <span class="row-end">${bal[m.id] ? owed(sh.of(bal[m.id]), sh.currency, m.id === me) : ''}</span>
                </button>
              </li>`,
          )}
          <li><button class="row accent-text" data-add>${icon('userPlus')}<span class="row-main row-title">Person hinzufügen</span></button></li>
        </ul>

        <ul class="list card">
          <li><a class="row" href="/g/${g.id}/statistik">${icon('chart')}<span class="row-main row-title">Statistik</span>${icon('chevron', 'row-chevron')}</a></li>
          <li><a class="row" href="/g/${g.id}/verlauf">${icon('clock')}<span class="row-main row-title">Verlauf</span>${icon('chevron', 'row-chevron')}</a></li>
          <li><button class="row" data-export>${icon('download')}<span class="row-main row-title">Als CSV exportieren</span></button></li>
        </ul>

        <h3 class="section-head">Einladen</h3>
        <ul class="list card">
          <li><button class="row accent-text" data-invite-email>${icon('userPlus')}<span class="row-main"><span class="row-title">Per E-Mail einladen</span><span class="sub">Kommt in der App als Anfrage an</span></span></button></li>
          <li><button class="row accent-text" data-share>${icon('share')}<span class="row-main row-title">Link teilen</span></button></li>
        </ul>

        <ul class="list card">
          <li><button class="row danger-text" data-delete>${icon('trash')}<span class="row-main row-title">Gruppe löschen</span></button></li>
        </ul>
      </div>`;
  },

  mount(root, { params }) {
    const g = store.group(params.id);
    if (!g) return;
    const on = (sel, fn) => root.querySelector(sel)?.addEventListener('click', fn);

    on('[data-photo]', async () => {
      const photo = await pickPhoto({ aspect: 4 / 3 });
      if (photo) store.updateGroup(g.id, { photo });
    });
    on('[data-photo-remove]', async () => {
      if (await confirmDanger({ title: 'Gruppenfoto entfernen?', ok: 'Entfernen' })) store.updateGroup(g.id, { photo: null });
    });
    on('[data-emoji]', async () => {
      const emoji = await pickEmoji(g.emoji);
      if (emoji) store.updateGroup(g.id, { emoji });
    });
    // Without entries simply set; with entries every entry is booked again (preview first, see rebase.js).
    on('[data-currency]', async () => {
      const currency = await pickCurrency(g.currency, g.currency);
      if (!currency || currency === g.currency) return;
      if (g.expenses.length === 0) store.updateGroup(g.id, { currency });
      else currencySheet(g, currency);
    });
    on('[data-display]', async () => {
      const c = await pickCurrency(g.displayCurrency || g.currency, g.currency);
      if (c && c !== (g.displayCurrency || g.currency)) store.updateGroup(g.id, { displayCurrency: c === g.currency ? null : c });
    });
    on('[data-pay-currency]', async () => {
      const c = await pickCurrency(g.payCurrency || g.currency, g.currency);
      if (c && c !== (g.payCurrency || g.currency)) store.updateGroup(g.id, { payCurrency: c === g.currency ? null : c });
    });
    on('[data-add]', async () => {
      const name = await promptText({ title: 'Person hinzufügen', placeholder: 'Name', done: 'Hinzufügen' });
      if (name) store.addMember(g.id, name);
    });
    on('[data-delete]', async () => {
      if (!(await confirmDelete(g))) return;
      try {
        await store.deleteGroup(g.id);
      } catch {
        toast('Keine Verbindung', { error: true });
        return;
      }
      navigate('/', { replace: true, dir: 'back' });
      toast('Gruppe gelöscht');
    });
    on('[data-export]', async () => {
      // Same layout as a Splitwise export: opens in any spreadsheet and can be imported here again.
      const name = `${g.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'Gruppe'} ${new Date().toLocaleDateString('sv-SE')}.csv`;
      const file = new File([groupCsv(store.group(g.id))], name, { type: 'text/csv' });
      if (navigator.canShare?.({ files: [file] })) {
        navigator.share({ files: [file] }).catch(() => {});
      } else {
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    });
    // Invitation by e-mail: arrives in their app (or waits until they register with that address).
    on('[data-invite-email]', () => {
      const free = store.group(g.id).members.filter((m) => !m.archived && !m.claimed && m.id !== store.me(g.id));
      openSheet({
        title: 'Per E-Mail einladen',
        cancel: true,
        focus: 'input',
        body: html`<form class="prompt stack" novalidate>
          <input class="field" name="email" type="email" inputmode="email" placeholder="E-Mail" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send">
          ${free.length
            ? html`<label class="select-row"><span>In der Gruppe</span>
                <select name="member">
                  <option value="">Neue Person</option>
                  ${free.map((m) => html`<option value="${m.id}">${m.name}</option>`)}
                </select>${icon('chevron', 'row-chevron')}</label>`
            : ''}
          <p class="form-error" hidden></p>
          <button class="btn primary block" type="submit">Einladung senden</button>
        </form>`,
        mount(node, close) {
          const form = node.querySelector('form');
          const error = form.querySelector('.form-error');
          const send = form.querySelector('[type=submit]');
          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = form.elements.namedItem('email').value.trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
              error.textContent = 'E-Mail prüfen';
              error.hidden = false;
              return;
            }
            send.disabled = true;
            try {
              await store.inviteByEmail(g.id, email, form.elements.namedItem('member')?.value || null);
              close();
              toast('Einladung verschickt');
            } catch (err) {
              error.textContent = err.status ? err.message : 'Keine Verbindung';
              error.hidden = false;
              send.disabled = false;
            }
          });
        },
      });
    });
    on('[data-share]', async () => {
      let url;
      try {
        url = await store.invite(g.id);
      } catch {
        toast('Keine Verbindung', { error: true });
        return;
      }
      if (navigator.share) {
        navigator.share({ title: g.name, url }).catch(() => {});
      } else {
        await navigator.clipboard.writeText(url);
        toast('Link kopiert');
      }
    });

    const name = root.querySelector('[data-name]');
    const saveName = () => name.value.trim() && name.value.trim() !== g.name && store.updateGroup(g.id, { name: name.value.trim() });
    name.addEventListener('change', saveName);
    name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());

    root.querySelector('[data-simplify]').addEventListener('change', (e) => store.updateGroup(g.id, { simplify: e.target.checked }));
    root.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => store.updateGroup(g.id, { color: b.dataset.color })));
    root.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => memberSheet(g, store.member(g, b.dataset.member))));
  },
};
