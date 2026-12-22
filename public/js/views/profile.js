// Profile: name, password, sign out, app version.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar } from '../ui/bits.js';
import { store } from '../store.js';
import { promptText } from '../ui/pickers.js';
import { openSheet } from '../ui/sheet.js';
import { toast } from '../ui/toast.js';
import { confirmDanger } from '../ui/confirm.js';
import { VERSION } from '../version.js';
import { checkForUpdates } from '../update.js';
import { isInstalled, openInstall } from '../ui/install.js';
import { shareLink } from '../ui/share.js';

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
          await store.changePassword(String(f.get('old')), String(f.get('password')));
          close();
          toast('Passwort geändert');
        } catch (err) {
          error.textContent = err.status ? err.message : 'Keine Verbindung';
          error.hidden = false;
        }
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
        </ul>
        <ul class="list card">
          <li><button class="row accent-text" data-logout><span class="row-main row-title">Abmelden</span></button></li>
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
      if (name) await store.rename(name).catch(() => toast('Keine Verbindung', { error: true }));
    });
    on('[data-password]', passwordSheet);
    on('[data-install]', openInstall);
    on('[data-share-app]', () => shareLink({ title: 'Splittable', text: 'Gemeinsame Ausgaben einfach teilen:', url: location.origin }));
    on('[data-update]', async (e) => {
      const btn = e.currentTarget;
      const title = btn.querySelector('.row-title');
      btn.disabled = true;
      title.textContent = 'Suche …';
      const r = await checkForUpdates();
      if (r === 'current') toast('App ist aktuell');
      else if (r === 'offline') toast('Keine Verbindung', { error: true });
      title.textContent = 'Nach Updates suchen';
      btn.disabled = false;
    });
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
      await store.logout(); // shows the welcome page (app.js)
      toast('Abgemeldet');
    });
  },
};
