// Short message banner at the bottom (above the tab bar), optionally with an action (e.g. undo).
// Brief: 2.2 s, 4 s with an action. Goes away on the next page change, on tap, or when swiped down.
import { el, html } from './html.js';
import { icon } from './icons.js';

let current = null;

/** `error`: warning look. `icon`: what it is about (deleted: 'trash', offline: 'wifiOff'). `polite`: not instead of one still showing. */
export function toast(text, { action, onAction, error = false, icon: symbol = error ? 'alert' : 'check', ms = action ? 4000 : 2200, polite = false } = {}) {
  if (polite && current) return;
  current?.dismiss();
  const node = el(html`
    <div class="toast ${error ? 'error' : ''}" role="status">
      <span class="toast-icon">${icon(symbol)}</span>
      <span class="toast-text">${text}</span>
      ${action ? html`<button class="toast-action">${action}</button>` : ''}
    </div>
  `);
  const born = Date.now();
  const path = location.pathname;
  let timer = 0;
  const dismiss = () => {
    clearTimeout(timer);
    node.classList.remove('show');
    setTimeout(() => node.remove(), 300);
    if (current?.node === node) current = null;
  };
  node.addEventListener('click', (e) => {
    if (e.target.closest('.toast-action')) onAction?.();
    dismiss();
  });
  // Swipe down to dismiss.
  let y0 = null;
  node.addEventListener('touchstart', (e) => (y0 = e.touches[0].clientY), { passive: true });
  node.addEventListener('touchmove', (e) => {
    if (y0 !== null && e.touches[0].clientY - y0 > 12) {
      y0 = null;
      dismiss();
    }
  }, { passive: true });

  document.body.append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('show')));
  timer = setTimeout(dismiss, ms);
  current = { node, dismiss, born, path };
}

/** A failed call: the server's reason, else (offline) `offline`. */
export function toastError(err, offline = 'Keine Verbindung') {
  if (err?.status) toast(err.message, { error: true });
  else toast(offline, { error: true, icon: 'wifiOff' });
}

/** Called after every render: a banner from an earlier page does not follow to the next one. */
export function toastNavigated(path) {
  // A banner shown together with the page change (e.g. "Gruppe gelöscht" right after leaving) stays.
  if (current && path !== current.path && Date.now() - current.born > 600) current.dismiss();
}
