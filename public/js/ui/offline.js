// Without a connection: the pill in a header, and the line below balances saying from when they are. Online: nothing.
import { html } from './html.js';
import { icon } from './icons.js';
import { standText } from '../core/stand.js';
import { store } from '../store.js';

// Pages are drawn anew at any time: what fades out goes on where it was (a negative delay).
const since = (ms) => `animation-delay:-${Math.round(ms)}ms`;

/** "Offline"; once the connection is back "Online" for a moment. */
export function offlinePill() {
  if (!store.online()) return html`<span class="offline-pill">${icon('wifiOff')}<span>Offline</span></span>`;
  const back = store.backFor();
  return back === null ? '' : html`<span class="offline-pill back" style="${since(back)}">${icon('wifi')}<span>Online</span></span>`;
}

/** The mark of an entry not sent yet: `mark(attrs)` draws it; just sent, it fades out. */
export function unsynced(id, waiting, mark) {
  if (waiting) return mark('');
  const sent = store.sentFor(id);
  return sent === null ? null : mark('leaving', since(sent));
}

/**
 * "Stand: heute, 14:32", and how many own entries on top are not sent yet (of a group; without `gid`, of all).
 * `alone`: on a page without the pill, so it says "Offline" itself.
 */
export function stand(gid, { alone = false, count = true } = {}) {
  const back = store.online() ? store.backFor() : 0;
  if (back === null) return '';
  const at = store.syncedAt();
  const n = count ? store.waiting(gid).size : 0;
  const parts = [
    alone && !store.online() ? 'Offline' : null,
    at ? `Stand: ${standText(at)}` : null,
    n ? html`<span class="stand-own">${icon('wifiOff')}${n} nicht synchronisiert</span>` : null,
  ].filter(Boolean);
  return parts.length ? html`<p class="stand ${store.online() ? 'leaving' : ''}" style="${store.online() ? since(back) : ''}">${parts.map((p, i) => html`${i ? ' · ' : ''}${p}`)}</p>` : '';
}
