// Sign in / register. Shown whenever nobody is signed in.
// Switching modes happens in place: the name field slides open, nothing else is re-rendered.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { inviteToken } from '../core/invite.js';
import { groupTile } from '../ui/bits.js';
import { appHint, wireAppHint } from '../ui/app-hint.js';

/** The invitation someone came with, or null. */
const invitation = (query) => inviteToken(query.get('weiter'));

/** New here is who has an invitation and never signed in on this device. */
const startsNew = (query) => (query.has('neu') ? query.get('neu') === '1' : !!invitation(query) && !store.loginEmail());

export default {
  kind: 'sheet',
  render({ query }) {
    const register = startsNew(query);
    return html`
      <div class="screen welcome ${register ? 'is-register' : ''}">
        <div class="welcome-top">
          <img class="welcome-icon" src="/icons/icon-192.png" alt="" width="84" height="84">
          <h1>Splittable</h1>
        </div>
        ${invitation(query) ? appHint(location.origin + query.get('weiter')) : ''}
        <div class="segmented welcome-seg" role="tablist" style="--n:2;--i:${register ? 1 : 0}">
          <span class="segmented-thumb"></span>
          <button type="button" role="tab" aria-selected="${register ? 'false' : 'true'}" data-mode="login">Anmelden</button>
          <button type="button" role="tab" aria-selected="${register ? 'true' : 'false'}" data-mode="register">Registrieren</button>
        </div>
        <form class="welcome-form" novalidate>
          <div class="collapse"><div><input class="field" name="name" placeholder="Dein Name" autocomplete="given-name" maxlength="40" tabindex="${register ? 0 : -1}"></div></div>
          <input class="field" name="email" type="email" placeholder="E-Mail" autocomplete="email" autocapitalize="off" inputmode="email">
          <input class="field" name="password" type="password" placeholder="Passwort" autocomplete="${register ? 'new-password' : 'current-password'}">
          <label class="remember"><input type="checkbox" name="remember" checked><span class="tick">${icon('check')}</span>Angemeldet bleiben</label>
          <p class="form-error" hidden></p>
          <button class="btn primary block" type="submit"><span data-label>${register ? 'Konto erstellen' : 'Anmelden'}</span></button>
        </form>
      </div>`;
  },
  mount(root, { query }) {
    const screen = root.querySelector('.welcome');
    wireAppHint(root);
    const seg = root.querySelector('.welcome-seg');
    const form = root.querySelector('form');
    const error = root.querySelector('.form-error');
    const button = form.querySelector('button[type=submit]');
    const field = (n) => form.elements.namedItem(n);
    let register = startsNew(query);

    const token = invitation(query);
    if (token) {
      const top = root.querySelector('.welcome-top');
      store.teaser(token).then(
        (t) => (top.innerHTML = html`${groupTile(t, 'xl')}<h1>${t.name}</h1><p class="welcome-from">${t.from ? html`<b>${t.from}</b> lädt dich auf Splittable ein` : 'Du bist auf Splittable eingeladen'}</p>`),
        (err) => err.status === 404 && top.insertAdjacentHTML('beforeend', html`<p class="welcome-from">Diese Einladung ist ungültig oder schon benutzt</p>`),
      );
    }

    const setMode = (r) => {
      register = r;
      screen.classList.toggle('is-register', r);
      seg.style.setProperty('--i', r ? 1 : 0);
      seg.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String((b.dataset.mode === 'register') === r)));
      field('name').tabIndex = r ? 0 : -1;
      field('password').autocomplete = r ? 'new-password' : 'current-password';
      button.querySelector('[data-label]').textContent = r ? 'Konto erstellen' : 'Anmelden';
      error.hidden = true;
      const q = new URLSearchParams(location.search);
      if (r) q.set('neu', '1');
      else if (token) q.set('neu', '0');
      else q.delete('neu');
      history.replaceState(history.state, '', `/willkommen${q.size ? `?${q}` : ''}`);
    };
    seg.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode === 'register')));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = field('email').value.trim();
      const password = field('password').value;
      const name = field('name').value.trim();
      const remember = field('remember').checked;
      const show = (msg) => {
        error.textContent = msg;
        error.hidden = false;
      };
      if (register && !name) return show('Name fehlt');
      if (!email.includes('@')) return show('E-Mail prüfen');
      if (password.length < 8) return show('Passwort: mindestens 8 Zeichen');
      button.disabled = true;
      error.hidden = true;
      try {
        if (register) await store.register(name, email, password, remember);
        else await store.login(email, password, remember);
        navigate(new URLSearchParams(location.search).get('weiter') ?? '/', { replace: true, dir: 'down' });
      } catch (err) {
        show(err.status ? err.message : 'Keine Verbindung');
        button.disabled = false;
      }
    });
  },
};
