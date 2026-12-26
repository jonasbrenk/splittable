// Invitation link, signed in: who invites to what and "Beitreten"; then, if there are names to pick from, who you are;
// at the end, that you are in.
// Looks like the invitation when signed out (welcome.js).
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile } from '../ui/bits.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { busy } from '../ui/busy.js';
import { appHint, wireAppHint } from '../ui/app-hint.js';

const later = html`<a class="link quiet" href="/" data-back="/">Nicht jetzt</a>`;

const invitation = (p) => html`
  <div class="welcome-top">${groupTile(p, 'xl')}<h1>${p.name}</h1></div>
  <p class="welcome-from">${p.from ? html`<b>${p.from}</b> lädt dich in diese Gruppe ein` : 'Du bist in diese Gruppe eingeladen'}</p>
  <button class="btn primary block" data-join>Beitreten</button>
  <p class="form-error" hidden></p>
  <div class="welcome-links">${later}${appHint(location.origin + location.pathname)}</div>`;

const whoAreYou = (p, free) => html`
  <div class="welcome-top"><h1>Wer bist du?</h1></div>
  <p class="welcome-from">Diese Namen gibt es schon in <b>${p.name}</b></p>
  <ul class="list card">
    ${free.map((m) => html`<li><button class="row" data-member="${m.id}">${avatar(m)}<span class="row-main row-title">${m.name}</span>${icon('chevron', 'row-chevron')}</button></li>`)}
    <li><button class="row accent-text" data-new><span class="av add">${icon('plus')}</span><span class="row-main row-title">Ich stehe nicht in der Liste</span></button></li>
  </ul>
  <p class="form-error" hidden></p>
  <div class="welcome-links">${later}</div>`;

const joined = (g) => html`
  <div class="welcome-top"><span class="joined-tile">${groupTile(g, 'xl')}<span class="joined-check">${icon('check')}</span></span><h1>Du bist dabei!</h1></div>
  <p class="welcome-from" role="status">Du bist der Gruppe <b>${g.name}</b> beigetreten</p>
  <button class="btn primary block" data-open>Zur Gruppe</button>`;

const failed = (text, again) => html`
  <div class="welcome-top"><img class="welcome-icon" src="/icons/icon-192.png" alt="" width="84" height="84"><h1>Splittable</h1></div>
  <p class="welcome-from">${text}</p>
  ${again ? html`<button class="btn primary block" data-again>Erneut versuchen</button><div class="welcome-links">${later}</div>` : html`<a class="btn primary block" href="/" data-back="/">Zu meinen Gruppen</a>`}`;

export default {
  kind: 'sheet',
  render: () => html`<div class="screen welcome join"><div class="welcome-intro"><div class="spinner late"></div></div></div>`,
  mount(root, ctx) {
    load(root.querySelector('.welcome-intro'), ctx.params.token);
  },
};

async function load(box, token) {
  // Tapped "Beitreten" already, before signing in (welcome.js)?
  const joining = sessionStorage.getItem('sf-joining') === token;

  const show = (content) => {
    box.innerHTML = content;
    box.animate({ opacity: [0, 1] }, { duration: 220, easing: 'ease-out' });
  };

  let p;
  try {
    p = await store.preview(token);
  } catch (err) {
    if (err.status === 404) return show(failed('Diese Einladung ist ungültig oder schon benutzt'));
    show(failed('Keine Verbindung', true));
    box.querySelector('[data-again]').addEventListener('click', (e) => busy(e.currentTarget, () => load(box, token)));
    return;
  }
  sessionStorage.removeItem('sf-joining');
  if (p.member) return navigate(`/g/${p.id}`, { replace: true });
  const free = p.members.filter((m) => !m.claimed);

  const join = async (choice) => {
    try {
      const g = await store.join(token, choice);
      show(joined(g));
      box.querySelector('[data-open]').addEventListener('click', () => navigate(`/g/${g.id}`, { replace: true, dir: 'down', top: true }));
    } catch (err) {
      if (!box.querySelector('.form-error')) showInvitation();
      const error = box.querySelector('.form-error');
      error.textContent = err.status ? err.message : 'Keine Verbindung';
      error.hidden = false;
    }
  };
  const onTap = (b, choice) => b.addEventListener('click', () => busy(b, () => join(choice)));
  const asNew = { name: store.user().name };

  const showNames = () => {
    show(whoAreYou(p, free));
    box.querySelectorAll('[data-member]').forEach((b) => onTap(b, { memberId: b.dataset.member }));
    onTap(box.querySelector('[data-new]'), asNew);
  };
  const showInvitation = () => {
    show(invitation(p));
    wireAppHint(box);
    const b = box.querySelector('[data-join]');
    if (free.length) b.addEventListener('click', showNames);
    else onTap(b, asNew);
  };

  if (!joining) showInvitation();
  else if (free.length) showNames();
  else join(asNew);
}
