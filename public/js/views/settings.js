// Group settings: look, currency, members, sharing.
import { foreignCurrencies } from '../core/history.js';
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile, owed, GROUP_COLORS } from '../ui/bits.js';
import { balances, involved } from '../core/balances.js';
import { store } from '../store.js';
import { openSheet } from '../ui/sheet.js';
import { confirmDanger } from '../ui/confirm.js';
import { pickEmoji, pickCurrency, promptText } from '../ui/pickers.js';
import { pickPhoto } from '../ui/photo.js';
import { toast, toastError } from '../ui/toast.js';
import { notFound } from './group.js';
import { navigate } from '../router.js';
import { shareLink } from '../ui/share.js';
import { busy } from '../ui/busy.js';
import { EMAIL_INVITES } from '../core/invite.js';
import { groupCsv } from '../core/csv.js';
import { rebase, ratesNeeded } from '../core/rebase.js';
import { ratesFor } from '../core/rates.js';
import { formatMoney } from '../core/money.js';
import { el } from '../ui/html.js';
import { pushSupported } from '../push.js';
import { quickSwitch, switchAttrs } from '../ui/switch.js';

export function swatches(selected) {
  return html`<div class="swatches" role="radiogroup" aria-label="Farbe">
    ${Object.entries(GROUP_COLORS).map(
      ([k, [c, dark]]) => html`<button class="swatch ${k === selected ? 'on' : ''}" style="--c:${c};--c-dark:${dark}" data-color="${k}" role="radio" aria-checked="${k === selected}" aria-label="${k}"></button>`,
    )}
  </div>`;
}

/**
 * Adding a person (or inviting one already in the group, `m`): with an e-mail they get an invitation in their app
 * (or once they register with it) and take this place; their account's name replaces the one typed here. Without EMAIL_INVITES: only the name.
 */
function addSheet(g, m = null) {
  return openSheet({
    title: m ? `${m.name} einladen` : 'Person hinzufügen',
    cancel: true,
    focus: 'input',
    body: html`<form class="prompt stack" novalidate>
      ${m ? '' : html`<input class="field" name="name" placeholder="Name" autocomplete="off" enterkeyhint="${EMAIL_INVITES ? 'next' : 'done'}" maxlength="40">`}
      ${EMAIL_INVITES ? html`<input class="field" name="email" type="email" inputmode="email" placeholder="${m ? 'E-Mail' : 'E-Mail (optional)'}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send">` : ''}
      <p class="form-error" hidden></p>
      <button class="btn primary block" type="submit">${m ? 'Einladung senden' : 'Hinzufügen'}</button>
    </form>`,
    mount(node, close) {
      const form = node.querySelector('form');
      const error = form.querySelector('.form-error');
      const send = form.querySelector('[type=submit]');
      const fail = (text) => {
        error.textContent = text;
        error.hidden = false;
        send.disabled = false;
      };
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = m ? m.name : form.elements.namedItem('name').value.trim().replace(/\s+/g, ' ');
        const email = form.elements.namedItem('email')?.value.trim() ?? '';
        if (!name) return fail('Name fehlt');
        if ((email || m) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('E-Mail prüfen');
        send.disabled = true;
        const id = m ? m.id : store.addMember(g.id, name);
        if (!email) return close();
        try {
          await store.sent(g.id); // the place must be on the server before it can be offered
          await store.inviteByEmail(g.id, email, id);
          close();
          toast('Einladung verschickt');
        } catch (err) {
          if (!m) {
            // Added all the same; the invitation can be sent from the person later.
            close();
            if (err.status) toast(`Hinzugefügt. ${err.message}`, { error: true });
            else toast('Hinzugefügt. Einladung nicht verschickt: keine Verbindung', { error: true, icon: 'wifiOff' });
          } else fail(err.status ? err.message : 'Keine Verbindung');
        }
      });
    },
  });
}

/** Shares an invite link: the one kept ready, else a new one. */
async function shareInvite(g) {
  const share = async (url) => {
    if (await shareLink({ url })) store.inviteUsed(g.id);
  };
  const ready = store.inviteLink(g.id);
  if (ready) return share(ready);
  try {
    await share(await store.invite(g.id));
  } catch (err) {
    toastError(err);
  }
}

/** Who made the group may delete it (no owner yet: a group not yet at the server, made here). */
const isOwner = (g) => !g.owner || g.owner === store.me(g.id);

function memberSheet(g, m) {
  const me = store.me(g.id);
  const bal = balances(g)[m.id] ?? 0;
  if (m.claimed && !m.archived && m.id !== me && m.id === g.owner) return; // nothing to do here
  return openSheet({
    title: m.name,
    body: html`
      <ul class="list card">
        ${m.id === me
          ? html`<li><button class="row" data-act="profile">${icon('pencil')}<span class="row-main row-title">Name im Profil ändern</span>${icon('chevron', 'row-chevron')}</button></li>`
          : m.claimed
            ? ''
            : html`<li><button class="row" data-act="rename">${icon('pencil')}<span class="row-main row-title">Umbenennen</span></button></li>
                ${m.archived || !EMAIL_INVITES ? '' : html`<li><button class="row" data-act="invite">${icon('userPlus')}<span class="row-main row-title">Per E-Mail einladen</span></button></li>`}`}
        ${m.archived && m.claimed
          ? // They decide themselves: back only by a link (the server refuses anything else).
            html`<li><button class="row" data-act="link">${icon('share')}<span class="row-main"><span class="row-title">Einladungslink teilen</span><span class="sub">Damit kann ${m.name} zurückkommen</span></span></button></li>`
          : m.archived
          ? html`<li><button class="row" data-act="restore">${icon('userPlus')}<span class="row-main row-title">Wiederherstellen</span></button></li>`
          : m.id === me || m.id === g.owner
            ? '' // I leave the group myself; who made it cannot be removed
            : html`<li><button class="row danger-text" data-act="archive" ${bal !== 0 ? 'disabled' : ''}>
                ${icon('trash')}<span class="row-main"><span class="row-title">Entfernen</span>${bal !== 0 ? html`<span class="sub">Erst ausgleichen</span>` : ''}</span>
              </button></li>`}
      </ul>`,
    mount(node, close) {
      node.querySelectorAll('[data-act]').forEach((b) =>
        b.addEventListener('click', async () => {
          const act = b.dataset.act;
          close();
          if (act === 'profile') navigate('/profil/name');
          if (act === 'invite') addSheet(g, m);
          if (act === 'link') shareInvite(g);
          if (act === 'rename') {
            const name = await promptText({ title: 'Name', value: m.name });
            if (name) store.updateMember(g.id, m.id, { name });
          }
          if (act === 'archive') {
            store.updateMember(g.id, m.id, { archived: true });
            toast(`${m.name} entfernt`);
          }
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
    title: `Auf ${to} umstellen?`,
    cancel: true,
    body: html`
      <p class="sheet-text">Alle Beträge werden in ${to} umgerechnet.</p>
      <div data-preview><div class="spinner"></div></div>`,
    async mount(node, close) {
      const box = node.querySelector('[data-preview]');
      const fx = await ratesFor(ratesNeeded(g, to), to);
      if (!fx) {
        box.replaceWith(el(html`<p class="sheet-text bad-text">Wechselkurse gerade nicht verfügbar. Bitte später erneut versuchen.</p>`));
        return;
      }
      const before = balances(g);
      const after = balances({ ...g, expenses: rebase(g, to, fx.rates, fx.tables) });
      const people = g.members.filter((m) => !m.archived || before[m.id] || after[m.id]);
      box.replaceWith(el(html`<div>
        <ul class="list card">
          ${people.map((m) => html`<li class="row">
            ${avatar(m, 'sm')}
            <span class="row-main"><span class="row-title">${m.name}${m.id === me ? html` <span class="tag">Du</span>` : ''}</span><span class="sub">vorher ${signed(before[m.id] ?? 0, g.currency)}</span></span>
            <span class="row-end">${owed(after[m.id] ?? 0, to, m.id === me)}</span>
          </li>`)}
        </ul>
        <div class="confirm-actions"><button class="btn primary" data-ok>Umstellen</button></div>
      </div>`));
      node.querySelector('[data-ok]').addEventListener('click', () => {
        if (store.group(g.id)?.currency !== g.currency) return close(); // changed meanwhile
        store.changeCurrency(g.id, to, fx);
        close();
        toast(`Gruppenwährung: ${to}`);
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
    // Removed: kept (apart) only who is part of an entry; whoever never was is simply gone.
    const part = involved(g);
    const members = g.members.filter((m) => !m.archived);
    const former = g.members.filter((m) => m.archived && part.has(m.id));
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
              <input type="checkbox" ${switchAttrs(`simplify-${g.id}`, g.simplify !== false)}>
            </label>
          </li>
          ${pushSupported() && Notification.permission === 'granted'
            ? html`<li>
                <label class="row">
                  <span class="row-main row-title">Mitteilungen</span>
                  <input type="checkbox" ${switchAttrs(`mute-${g.id}`, !store.muted(g.id))}>
                </label>
              </li>`
            : ''}
        </ul>

        <h3 class="section-head">Währung</h3>
        <ul class="list card">
          <li>
            <button class="row" data-currency>
              <span class="row-main row-title">Gruppenwährung</span><span class="row-end sub">${g.currency}</span>${icon('chevron', 'row-chevron')}
            </button>
          </li>
          <li>
            <button class="row" data-pay-currency>
              <span class="row-main row-title">Standard für Ausgaben</span><span class="row-end sub">${payIn}</span>${icon('chevron', 'row-chevron')}
            </button>
          </li>
        </ul>

        <h3 class="section-head">Personen</h3>
        <ul class="list card">
          ${members.map(
            (m) => html`
              <li>
                <button class="row" data-member="${m.id}">
                  ${avatar(m, 'sm')}
                  <span class="row-main"><span class="row-title">${m.name}${m.id === me ? html` <span class="tag">Du</span>` : ''}</span></span>
                  <span class="row-end">${bal[m.id] ? owed(bal[m.id], g.currency, m.id === me) : ''}</span>
                </button>
              </li>`,
          )}
          <li><button class="row accent-text" data-add>${icon('userPlus')}<span class="row-main row-title">Person hinzufügen</span></button></li>
          <li><button class="row accent-text" data-share>${icon('share')}<span class="row-main"><span class="row-title">Einladungslink teilen</span><span class="sub">Gilt einmal, für eine Person</span></span></button></li>
        </ul>
        ${former.length
          ? html`<h3 class="section-head">Ehemalige</h3>
            <ul class="list card former">
              ${former.map(
                (m) => html`
                  <li>
                    <button class="row" data-member="${m.id}">
                      ${avatar(m, 'sm')}
                      <span class="row-main row-title">${m.name}</span>
                    </button>
                  </li>`,
              )}
            </ul>`
          : ''}

        <ul class="list card">
          <li><a class="row" href="/g/${g.id}/statistik">${icon('chart')}<span class="row-main row-title">Statistik</span>${icon('chevron', 'row-chevron')}</a></li>
          <li><a class="row" href="/g/${g.id}/verlauf">${icon('clock')}<span class="row-main row-title">Verlauf</span>${icon('chevron', 'row-chevron')}</a></li>
          ${foreignCurrencies(g).length ? html`<li><a class="row" href="/g/${g.id}/kurse">${icon('cash')}<span class="row-main row-title">Kurse</span>${icon('chevron', 'row-chevron')}</a></li>
            <li><a class="row" href="/umrechner?von=${foreignCurrencies(g)[0]}&nach=${g.currency}">${icon('swap')}<span class="row-main row-title">Währungsrechner</span>${icon('chevron', 'row-chevron')}</a></li>` : ''}
          <li><button class="row" data-export>${icon('download')}<span class="row-main row-title">Als CSV exportieren</span></button></li>
        </ul>

        <ul class="list card">
          ${isOwner(g)
            ? html`<li><button class="row danger-text" data-delete>${icon('trash')}<span class="row-main row-title">Gruppe löschen</span></button></li>`
            : html`<li><button class="row danger-text" data-leave>${icon('leave')}<span class="row-main row-title">Gruppe verlassen</span></button></li>`}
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
    on('[data-pay-currency]', async () => {
      const c = await pickCurrency(g.payCurrency || g.currency, g.currency);
      if (c && c !== (g.payCurrency || g.currency)) store.updateGroup(g.id, { payCurrency: c === g.currency ? null : c });
    });
    on('[data-add]', () => addSheet(g));
    on('[data-delete]', async () => {
      if (!(await confirmDelete(g))) return;
      try {
        await store.deleteGroup(g.id);
      } catch (err) {
        toastError(err);
        return;
      }
      navigate('/', { replace: true, dir: 'back' });
      toast('Gruppe gelöscht');
    });
    on('[data-leave]', async () => {
      if ((balances(g)[store.me(g.id)] ?? 0) !== 0) {
        toast('Erst ausgleichen', { icon: 'wallet', action: 'Salden', onAction: () => navigate(`/g/${g.id}/salden`) });
        return;
      }
      if (!(await confirmDanger({ title: 'Gruppe verlassen?', ok: 'Verlassen' }))) return;
      try {
        await store.leaveGroup(g.id);
      } catch (err) {
        toastError(err);
        return;
      }
      navigate('/', { replace: true, dir: 'back' });
      toast('Gruppe verlassen');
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
    // Loaded ahead, so a tap opens the share sheet right away (iOS allows it only directly on the tap).
    store.invite(g.id).catch(() => {});
    on('[data-share]', (e) => busy(e.currentTarget, () => shareInvite(g)));

    const name = root.querySelector('[data-name]');
    const saveName = () => name.value.trim() && name.value.trim() !== g.name && store.updateGroup(g.id, { name: name.value.trim() });
    name.addEventListener('change', saveName);
    name.addEventListener('keydown', (e) => e.key === 'Enter' && name.blur());

    quickSwitch(root, `simplify-${g.id}`, {
      done: (on) => toast(on ? 'Schulden vereinfacht' : 'Vereinfachung aufgehoben'),
      save: (on) => store.updateGroup(g.id, { simplify: on }),
    });
    quickSwitch(root, `mute-${g.id}`, {
      done: (on) => toast(on ? 'Mitteilungen aktiviert' : 'Gruppe stummgeschaltet'),
      save: (on) => store.setMuted(g.id, !on),
    });
    root.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => store.updateGroup(g.id, { color: b.dataset.color })));
    root.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => memberSheet(g, store.member(g, b.dataset.member))));
  },
};
