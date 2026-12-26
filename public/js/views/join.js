// Invitation link, signed in: who invites to what and "Beitreten"; then, if there are names to pick from, who you are.
// Looks like the invitation when signed out (welcome.js).
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile } from '../ui/bits.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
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

const failed = (text) => html`
  <div class="welcome-top"><img class="welcome-icon" src="/icons/icon-192.png" alt="" width="84" height="84"><h1>Splittable</h1></div>
  <p class="welcome-from">${text}</p>
  <a class="btn primary block" href="/" data-back="/">Zu meinen Gruppen</a>`;

export default {
  kind: 'sheet',
  render: () => html`<div class="screen welcome join"><div class="welcome-intro"><div class="spinner"></div></div></div>`,
  mount(root, ctx) {
    load(root.querySelector('.welcome-intro'), ctx.params.token);
  },
};

async function load(box, token) {
  let p;
  try {
    p = await store.preview(token);
  } catch (err) {
    box.innerHTML = failed(err.status ? 'Diese Einladung ist ungültig oder schon benutzt' : 'Keine Verbindung');
    return;
  }
  if (p.member) return navigate(`/g/${p.id}`, { replace: true });
  const free = p.members.filter((m) => !m.claimed);

  const join = async (choice) => {
    try {
      const g = await store.join(token, choice);
      navigate(`/g/${g.id}`, { replace: true, dir: 'down' });
    } catch (err) {
      const error = box.querySelector('.form-error');
      error.textContent = err.status ? err.message : 'Keine Verbindung';
      error.hidden = false;
    }
  };
  const joinNew = () => join({ name: store.user().name });
  const next = () => {
    if (!free.length) return joinNew();
    box.innerHTML = whoAreYou(p, free);
    box.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => join({ memberId: b.dataset.member })));
    box.querySelector('[data-new]').addEventListener('click', joinNew);
  };

  // Tapped "Beitreten" already, before signing in (welcome.js)?
  const joining = sessionStorage.getItem('sf-joining') === token;
  sessionStorage.removeItem('sf-joining');
  if (joining && free.length) return next();
  box.innerHTML = invitation(p);
  wireAppHint(box);
  box.querySelector('[data-join]').addEventListener('click', next);
  if (joining) next();
}
