// Without a connection: the pill in a header, and the line below balances saying from when they are. Online: nothing.
import { html } from './html.js';
import { icon } from './icons.js';
import { standText } from '../core/stand.js';
import { store } from '../store.js';

export const offlinePill = () => (store.online() ? '' : html`<span class="offline-pill">${icon('wifiOff')}<span>Offline</span></span>`);

/**
 * "Stand: heute, 14:32", and how many own entries on top are not sent yet (of a group; without `gid`, of all).
 * `alone`: on a page without the pill, so it says "Offline" itself.
 */
export function stand(gid, { alone = false, count = true } = {}) {
  if (store.online()) return '';
  const at = store.syncedAt();
  const n = count ? store.waiting(gid).size : 0;
  const parts = [
    alone ? 'Offline' : null,
    at ? `Stand: ${standText(at)}` : null,
    n ? html`<span class="stand-own"><i class="dashed" aria-hidden="true"></i>${n} nicht synchronisiert</span>` : null,
  ].filter(Boolean);
  return parts.length ? html`<p class="stand">${parts.map((p, i) => html`${i ? ' · ' : ''}${p}`)}</p>` : '';
}
