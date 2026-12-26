// Sign in / register. Shown whenever nobody is signed in. Someone with an invitation first sees only that; the form
// comes with "Beitreten" (`neu` is in the address then).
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

const startsNew = (query) => query.get('neu') === '1';

let teaser = { token: null, t: null }; // the invitation shown last, so the form has it at once

const logo = html`<img class="welcome-icon" src="/icons/icon-192.png" alt="" width="84" height="84"><h1>Splittable</h1>`;
/** What to do now, for someone on the way into a group. */
const step = (register) => (register ? 'Erstelle ein Konto, um beizutreten' : 'Melde dich an, um beizutreten');
const invitationTop = (t) => html`${groupTile(t, 'xl')}<h1>${t.name}</h1>`;

/** Puts the group in place of the app's logo. Returns the invitation; throws when there is none to show. */
async function showInvitation(token, top) {
  if (teaser.token !== token) teaser = { token, t: await store.teaser(token) };
  top.innerHTML = invitationTop(teaser.t);
  return teaser.t;
}

/** The first page behind an invitation link: who invites to what, and one button. */
const intro = {
  render({ query }) {
    // Who signed in on this device before has an account.
    const next = new URLSearchParams({ weiter: query.get('weiter'), neu: store.loginEmail() ? '0' : '1' });
    return html`
      <div class="screen welcome">
        <div class="welcome-intro" hidden>
          <div class="welcome-top"></div>
          <p class="welcome-from"></p>
          <a class="btn primary block" href="/willkommen?${next}">Beitreten</a>
        </div>
        ${appHint(location.origin + query.get('weiter'))}
      </div>`;
  },
  mount(root, { query }) {
    const box = root.querySelector('.welcome-intro');
    const top = box.querySelector('.welcome-top');
    const from = box.querySelector('.welcome-from');
    showInvitation(invitation(query), top)
      .then((t) => (from.innerHTML = t.from ? html`<b>${t.from}</b> lädt dich auf Splittable ein` : 'Du bist auf Splittable eingeladen'))
      .catch((err) => {
        top.innerHTML = logo;
        if (err.status !== 404) return (from.textContent = 'Du bist in eine Gruppe eingeladen');
        from.textContent = 'Diese Einladung ist ungültig oder schon benutzt';
        root.querySelector('.app-hint')?.remove();
        const a = box.querySelector('.btn');
        a.textContent = 'Zu Splittable';
        a.setAttribute('href', '/willkommen');
      })
      .finally(() => (box.hidden = false));
    wireAppHint(root);
  },
};
const isIntro = (query) => !!invitation(query) && !query.has('neu');

export default {
  kind: 'sheet',
  render(ctx) {
    const { query } = ctx;
    if (isIntro(query)) return intro.render(ctx);
    const register = startsNew(query);
    return html`
      <div class="screen welcome ${register ? 'is-register' : ''}">
        <div class="welcome-top">
          ${teaser.t && teaser.token === invitation(query) ? invitationTop(teaser.t) : logo}
        </div>
        ${invitation(query) ? html`<p class="welcome-from">${step(register)}</p>` : ''}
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
  mount(root, ctx) {
    const { query } = ctx;
    if (isIntro(query)) return intro.mount(root, ctx);
    const screen = root.querySelector('.welcome');
    const seg = root.querySelector('.welcome-seg');
    const form = root.querySelector('form');
    const error = root.querySelector('.form-error');
    const button = form.querySelector('button[type=submit]');
    const field = (n) => form.elements.namedItem(n);
    let register = startsNew(query);

    const token = invitation(query);
    if (token) showInvitation(token, root.querySelector('.welcome-top')).catch(() => {});

    const setMode = (r) => {
      register = r;
      screen.classList.toggle('is-register', r);
      seg.style.setProperty('--i', r ? 1 : 0);
      seg.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String((b.dataset.mode === 'register') === r)));
      field('name').tabIndex = r ? 0 : -1;
      field('password').autocomplete = r ? 'new-password' : 'current-password';
      button.querySelector('[data-label]').textContent = r ? 'Konto erstellen' : 'Anmelden';
      if (token) root.querySelector('.welcome-from').textContent = step(r);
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
        if (token) sessionStorage.setItem('sf-joining', token); // "Beitreten" was tapped already (join.js)
        navigate(new URLSearchParams(location.search).get('weiter') ?? '/', { replace: true, dir: 'down' });
      } catch (err) {
        show(err.status ? err.message : 'Keine Verbindung');
        button.disabled = false;
      }
    });
  },
};
