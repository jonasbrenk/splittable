// Invitation opened in Safari although the app is installed: iOS never hands links to a home-screen app. This card
// explains the way in and copies the link for it. Only in the browser on iPhone/iPad (elsewhere links reach the app).
import { html } from './html.js';
import { icon } from './icons.js';
import { isInstalled } from './install.js';
import { toast } from './toast.js';

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const needsAppHint = () => IOS && !isInstalled();

/** `link`: the full invitation link to copy. */
export function appHint(link) {
  if (!needsAppHint()) return '';
  return html`
    <div class="app-hint" data-link="${link}">
      <div class="app-hint-text">
        <b>Splittable als App installiert?</b>
        <span>Links öffnen sich in Safari. Link kopieren und in der App unter ${icon('plus', 'inline')} → Gruppe beitreten einfügen.</span>
      </div>
      <button class="btn tonal small" type="button" data-copy-link>${icon('clipboard', 'inline')} Link kopieren</button>
    </div>`;
}

/** Wires the copy button of an `appHint` inside `root`. */
export function wireAppHint(root) {
  const box = root.querySelector('.app-hint');
  box?.querySelector('[data-copy-link]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(box.dataset.link);
      toast('Link kopiert – jetzt in der App einfügen');
    } catch {
      toast('Kopieren nicht möglich', { error: true });
    }
  });
}
