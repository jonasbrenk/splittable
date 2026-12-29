// Profile: the ways to my account's settings (account.js), sign out, app version.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar } from '../ui/bits.js';
import { store } from '../store.js';
import { openSheet } from '../ui/sheet.js';
import { toast, toastError } from '../ui/toast.js';
import { confirmDanger } from '../ui/confirm.js';
import { VERSION } from '../version.js';
import { checkForUpdates } from '../update.js';
import { isInstalled, openInstall } from '../ui/install.js';
import { shareLink } from '../ui/share.js';
import { busy } from '../ui/busy.js';
import { disablePush, enablePush, pushEnabled, pushSupported, PushError } from '../push.js';
import { savedSwitch, switchAttrs } from '../ui/switch.js';

let pushOn = false; // this device, as last checked (the check is async; kept across live re-renders)

function deleteSheet() {
  return openSheet({
    title: 'Konto löschen?',
    cancel: true,
    body: html`<p class="sheet-text">Gruppen, die nur du nutzt, werden gelöscht. In den anderen bleiben deine Einträge.</p>
      <form class="prompt stack">
      <input class="vh" type="email" name="username" autocomplete="username" value="${store.loginEmail()}" tabindex="-1" aria-hidden="true">
      <input class="field" type="password" name="password" placeholder="Passwort" autocomplete="current-password">
      <p class="form-error" hidden></p>
      <button class="btn danger block" type="submit">Konto löschen</button>
    </form>`,
    mount(node, close) {
      const form = node.querySelector('form');
      const error = node.querySelector('.form-error');
      const submit = form.querySelector('[type=submit]');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(submit, async () => {
          try {
            await store.deleteAccount(String(new FormData(form).get('password')));
          } catch (err) {
            error.textContent = err.status ? err.message : 'Keine Verbindung';
            error.hidden = false;
            return;
          }
          await disablePush(); // this device's subscription (the server has dropped it already)
          pushOn = false;
          close();
          toast('Konto gelöscht');
        });
      });
    },
  });
}

export default {
  live: true,
  render() {
    const u = store.user();
    if (!u) return '';
    return html`
      <div class="screen profile tab-root">
        <header class="bar bar-home">
          <h1 class="large-title">Profil</h1>
        </header>
        <div class="profile-head">
          ${avatar(u, 'xl')}
          <h1>${u.name}</h1>
        </div>
        <ul class="list card">
          <li><a class="row" href="/profil/name">${icon('pencil')}<span class="row-main row-title">Name</span>${icon('chevron', 'row-chevron')}</a></li>
          <li><a class="row" href="/profil/passwort">${icon('lock')}<span class="row-main row-title">Passwort</span>${icon('chevron', 'row-chevron')}</a></li>
          <li><a class="row" href="/profil/zahlungsdaten">${icon('wallet')}<span class="row-main row-title">Zahlungsdaten</span><span class="row-end sub">${[u.paypal && 'PayPal', u.iban && 'IBAN'].filter(Boolean).join(', ')}</span>${icon('chevron', 'row-chevron')}</a></li>
        </ul>
        <ul class="list card">
          <li><a class="row" href="/umrechner">${icon('swap')}<span class="row-main row-title">Währungsrechner</span>${icon('chevron', 'row-chevron')}</a></li>
        </ul>
        ${pushSupported()
          ? html`<ul class="list card">
              <li>
                <label class="row">${icon('bell')}<span class="row-main row-title">Mitteilungen</span><input type="checkbox" ${switchAttrs('push', pushOn)}></label>
              </li>
            </ul>`
          : ''}
        <ul class="list card">
          <li><button class="row accent-text" data-logout><span class="row-main row-title">Abmelden</span></button></li>
          <li><button class="row danger-text" data-delete-account><span class="row-main row-title">Konto löschen</span></button></li>
        </ul>
        <ul class="list card">
          ${isInstalled() ? '' : html`<li><button class="row" data-install>${icon('plus')}<span class="row-main row-title">Als App installieren</span>${icon('chevron', 'row-chevron')}</button></li>`}
          <li><button class="row" data-share-app>${icon('share')}<span class="row-main row-title">Splittable weiterempfehlen</span></button></li>
          <li><button class="row" data-update>${icon('refresh')}<span class="row-main row-title">Nach Updates suchen</span></button></li>
        </ul>
        <p class="version">Splittable ${VERSION}</p>
      </div>`;
  },
  mount(root) {
    const on = (sel, fn) => root.querySelector(sel)?.addEventListener('click', fn);
    on('[data-install]', openInstall);
    on('[data-delete-account]', deleteSheet);
    on('[data-share-app]', (e) => busy(e.currentTarget, () => shareLink({ url: location.origin })));
    on('[data-update]', (e) => {
      const title = e.currentTarget.querySelector('.row-title');
      busy(e.currentTarget, async () => {
        title.textContent = 'Suche …';
        const r = await checkForUpdates(() => (title.textContent = 'Update wird geladen …'));
        if (r === 'current') toast('App ist aktuell');
        else if (r === 'offline') toastError(null);
        else if (r === 'failed') toast('Update fehlgeschlagen', { error: true });
        title.textContent = 'Nach Updates suchen';
      });
    });
    if (pushSupported()) {
      // This device's state is known only after an async check.
      pushEnabled().then((v) => {
        pushOn = v;
        const input = root.querySelector('[data-switch=push]');
        if (input && !input.classList.contains('saving')) input.checked = v;
      }, () => {});
      savedSwitch(root, 'push', {
        saved: () => pushOn,
        save: (on) => (on ? enablePush() : disablePush()),
        done: (on) => {
          pushOn = on;
          toast(on ? 'Mitteilungen aktiviert' : 'Mitteilungen deaktiviert');
        },
        failed: (err) => {
          if (err instanceof PushError && err.message === 'denied') toast('Mitteilungen in den Einstellungen erlauben', { error: true, icon: 'bell' });
          else if (err instanceof PushError) toast('Auf diesem Gerät nicht möglich', { error: true });
          else toastError(err);
        },
      });
    }
    on('[data-logout]', async (e) => {
      const btn = e.currentTarget;
      const title = btn.querySelector('.row-title');
      btn.disabled = true;
      // Unsaved changes would be lost: try to save them first.
      if (store.pending()) {
        title.textContent = 'Wird gespeichert …';
        await store.sync();
      }
      const left = store.pending();
      title.textContent = 'Abmelden';
      btn.disabled = false;
      const ok = await confirmDanger({
        title: 'Abmelden?',
        text: left ? `${left === 1 ? 'Eine Änderung ist' : `${left} Änderungen sind`} noch nicht gespeichert und ${left === 1 ? 'geht' : 'gehen'} verloren.` : '',
        ok: 'Abmelden',
      });
      if (!ok) return;
      btn.disabled = true;
      title.textContent = 'Wird abgemeldet …';
      await disablePush(); // the next account on this device must not get them
      pushOn = false;
      await store.logout(); // shows the welcome page (app.js)
      toast('Abgemeldet');
    });
  },
};
