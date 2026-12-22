// Profile: name, password, sign out, app version.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar } from '../ui/bits.js';
import { store } from '../store.js';
import { promptText } from '../ui/pickers.js';
import { openSheet } from '../ui/sheet.js';
import { toast, toastError } from '../ui/toast.js';
import { confirmDanger } from '../ui/confirm.js';
import { VERSION } from '../version.js';
import { checkForUpdates } from '../update.js';
import { isInstalled, openInstall } from '../ui/install.js';
import { shareLink } from '../ui/share.js';
import { busy } from '../ui/busy.js';
import { formatIban, iban, paypalName } from '../core/pay.js';
import { disablePush, enablePush, pushEnabled, pushSupported, PushError } from '../push.js';
import { savedSwitch, switchAttrs } from '../ui/switch.js';

let pushOn = false; // this device, as last checked (the check is async; kept across live re-renders)

/** PayPal.me name and IBAN: shown to the members of my groups when they owe me (ui/settle.js). */
function paySheet() {
  const u = store.user();
  return openSheet({
    title: 'Zahlungsdaten',
    cancel: true,
    focus: 'input',
    body: html`<form class="prompt stack">
      <input class="field" name="paypal" placeholder="PayPal.me-Name" value="${u.paypal ?? ''}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <input class="field" name="iban" placeholder="IBAN" value="${u.iban ? formatIban(u.iban) : ''}" autocomplete="off" autocapitalize="characters" spellcheck="false">
      <p class="sheet-text">Sichtbar für deine Gruppen.</p>
      <p class="form-error" hidden></p>
      <button class="btn primary block" type="submit">Speichern</button>
    </form>`,
    mount(node, close) {
      const form = node.querySelector('form');
      const error = node.querySelector('.form-error');
      const fail = (text) => {
        error.textContent = text;
        error.hidden = false;
      };
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = new FormData(form);
        const paypal = paypalName(f.get('paypal'));
        const account = iban(f.get('iban'));
        if (paypal === false) return fail('PayPal.me-Name prüfen');
        if (account === false) return fail('IBAN prüfen');
        try {
          await store.updateMe({ paypal, iban: account });
          close();
          toast('Gespeichert');
        } catch (err) {
          fail(err.status ? err.message : 'Keine Verbindung');
        }
      });
    },
  });
}

function passwordSheet() {
  return openSheet({
    title: 'Passwort ändern',
    cancel: true,
    focus: 'input',
    body: html`<form class="prompt stack">
      <input class="vh" type="email" name="username" autocomplete="username" value="${store.loginEmail()}" tabindex="-1" aria-hidden="true">
      <input class="field" type="password" name="old" placeholder="Aktuelles Passwort" autocomplete="current-password">
      <input class="field" type="password" name="password" placeholder="Neues Passwort" autocomplete="new-password" minlength="8">
      <p class="form-error" hidden></p>
      <button class="btn primary block" type="submit">Ändern</button>
    </form>`,
    mount(node, close) {
      const form = node.querySelector('form');
      const error = node.querySelector('.form-error');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = new FormData(form);
        try {
          if (String(f.get('password')).length < 8) throw Object.assign(new Error('Passwort: mindestens 8 Zeichen'), { status: 400 });
          const had = store.user().recovery;
          await store.changePassword(String(f.get('old')), String(f.get('password')));
          close();
          toast(had ? 'Passwort geändert, Code ungültig' : 'Passwort geändert');
        } catch (err) {
          error.textContent = err.status ? err.message : 'Keine Verbindung';
          error.hidden = false;
        }
      });
    },
  });
}

/** Makes a recovery code (with the password) and shows it, once. */
function recoverySheet() {
  return openSheet({
    title: 'Wiederherstellungscode',
    cancel: true,
    body: html`<div data-step>
      <p class="sheet-text">Damit setzt du ein neues Passwort, falls du deins vergisst.${store.user().recovery ? ' Ein neuer Code ersetzt den bisherigen.' : ''}</p>
      <form class="prompt stack">
        <input class="vh" type="email" name="username" autocomplete="username" value="${store.loginEmail()}" tabindex="-1" aria-hidden="true">
        <input class="field" type="password" name="password" placeholder="Passwort" autocomplete="current-password">
        <p class="form-error" hidden></p>
        <button class="btn primary block" type="submit">Code erstellen</button>
      </form>
    </div>`,
    mount(node, close) {
      const form = node.querySelector('form');
      const error = node.querySelector('.form-error');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(form.querySelector('[type=submit]'), async () => {
          let code;
          try {
            code = await store.createRecoveryCode(String(new FormData(form).get('password')));
          } catch (err) {
            error.textContent = err.status ? err.message : 'Keine Verbindung';
            error.hidden = false;
            return;
          }
          const step = node.querySelector('[data-step]');
          node.querySelector('.link[data-done]')?.remove(); // made already: only "Fertig"
          step.innerHTML = html`
            <p class="recovery-code">${code}</p>
            <p class="sheet-text">Bewahre ihn sicher auf, z. B. im Passwortmanager. Er wird nur jetzt angezeigt und gilt einmal.</p>
            <div class="prompt stack">
              <button class="btn primary block" type="button" data-copy>Kopieren</button>
              <button class="btn ghost block" type="button" data-done>Fertig</button>
            </div>`;
          step.querySelector('[data-done]').addEventListener('click', () => close());
          step.querySelector('[data-copy]').addEventListener('click', () =>
            navigator.clipboard.writeText(code).then(() => toast('Code kopiert'), () => toast('Kopieren nicht möglich', { error: true })));
        });
      });
    },
  });
}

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
          <li><button class="row" data-rename>${icon('pencil')}<span class="row-main row-title">Name ändern</span>${icon('chevron', 'row-chevron')}</button></li>
          <li><button class="row" data-password>${icon('lock')}<span class="row-main row-title">Passwort ändern</span>${icon('chevron', 'row-chevron')}</button></li>
          <li><button class="row" data-recovery>${icon('note')}<span class="row-main"><span class="row-title">Wiederherstellungscode</span><span class="sub">${u.recovery ? 'Eingerichtet' : 'Falls du dein Passwort vergisst'}</span></span>${icon('chevron', 'row-chevron')}</button></li>
          <li><button class="row" data-pay>${icon('wallet')}<span class="row-main row-title">Zahlungsdaten</span>${icon('chevron', 'row-chevron')}</button></li>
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
    on('[data-rename]', async () => {
      const name = await promptText({ title: 'Name', value: store.user().name });
      if (name) await store.updateMe({ name }).catch(toastError);
    });
    on('[data-password]', passwordSheet);
    on('[data-recovery]', recoverySheet);
    on('[data-pay]', paySheet);
    on('[data-install]', openInstall);
    on('[data-delete-account]', deleteSheet);
    on('[data-share-app]', (e) => busy(e.currentTarget, () => shareLink({ title: 'Splittable', text: 'Gemeinsame Ausgaben einfach teilen:', url: location.origin })));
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
