// Invitation link: pick who you are in the group, or join as someone new.
import { html } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { avatar, groupTile } from '../ui/bits.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { appHint, wireAppHint } from '../ui/app-hint.js';

export default {
  kind: 'sheet',
  render() {
    return html`
      <div class="screen sheet-screen join">
        <header class="bar sheet-bar">
          <a class="icon-btn" href="/" data-back="/" aria-label="Schließen">${icon('close')}</a>
          <span></span><span class="icon-btn" aria-hidden="true"></span>
        </header>
        <div class="join-body"><div class="spinner"></div></div>
      </div>`;
  },
  mount(root, ctx) {
    load(root, ctx);
  },
};

async function load(root, { params }) {
  {
    const body = root.querySelector('.join-body');
    let p;
    try {
      p = await store.preview(params.token);
    } catch (err) {
      body.innerHTML = html`<div class="empty"><p>${err.status ? 'Link ungültig oder schon benutzt' : 'Keine Verbindung'}</p></div>`;
      return;
    }
    if (p.member) return navigate(`/g/${p.id}`, { replace: true });
    const free = p.members.filter((m) => !m.claimed);
    // Came through "Beitreten" on the invitation, and there is nobody to pick: straight in.
    const joining = sessionStorage.getItem('sf-joining') === params.token;
    sessionStorage.removeItem('sf-joining');
    body.innerHTML = html`
      <div class="join-head">
        ${groupTile(p, 'xl')}
        <h1>${p.name}</h1>
      </div>
      ${appHint(location.origin + location.pathname)}
      ${free.length ? html`<h3 class="section-head">Wer bist du? Tippe auf deinen Namen</h3>
      <ul class="list card">
        ${free.map((m) => html`<li><button class="row" data-member="${m.id}">${avatar(m)}<span class="row-main row-title">${m.name}</span>${icon('chevron', 'row-chevron')}</button></li>`)}
        <li><button class="row accent-text" data-new><span class="av add">${icon('plus')}</span><span class="row-main row-title">Ich stehe nicht in der Liste</span></button></li>
      </ul>` : html`<button class="btn primary block" data-new>Beitreten</button>`}
      <p class="form-error" hidden></p>`;
    wireAppHint(body);
    const error = body.querySelector('.form-error');
    const join = async (choice) => {
      try {
        const g = await store.join(params.token, choice);
        navigate(`/g/${g.id}`, { replace: true, dir: 'down' });
      } catch (err) {
        error.textContent = err.status ? err.message : 'Keine Verbindung';
        error.hidden = false;
      }
    };
    body.querySelectorAll('[data-member]').forEach((b) => b.addEventListener('click', () => join({ memberId: b.dataset.member })));
    body.querySelector('[data-new]').addEventListener('click', () => join({ name: store.user().name }));
    if (joining && !free.length) join({ name: store.user().name });
  }
}
